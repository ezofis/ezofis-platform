using System.Globalization;
using System.Runtime.CompilerServices;
using SaaSApp.Workflow.Application.Tables;

namespace SaaSApp.Workflow.Infrastructure.Services.Tables;

/// <summary>Reading sources: files and connections, a piece at a time, so they can hold any number of rows.</summary>
public sealed partial class DataTableService
{
    /// <summary>Records asked for at a time: the most QuickBooks gives in one answer.</summary>
    private const int SourcePageSize = 1000;

    private sealed record SourceRow(string? ExternalId, IReadOnlyDictionary<string, string?> Values);

    /// <summary>
    /// Source rows keyed by source field name (file header or record field such as "BillAddr.City").
    /// The first rows (<see cref="Head"/>) are read at once; the rest only by <see cref="AllAsync"/>, once.
    /// </summary>
    private sealed class SourceRecords : IAsyncDisposable
    {
        private readonly IAsyncEnumerator<SourceRow> _rest;
        private readonly IAsyncDisposable? _owned;

        private SourceRecords(IReadOnlyList<string> fields, IReadOnlyList<SourceRow> head, IAsyncEnumerator<SourceRow> rest, IAsyncDisposable? owned)
        {
            Fields = fields;
            Head = head;
            _rest = rest;
            _owned = owned;
        }

        public IReadOnlyList<string> Fields { get; }
        public IReadOnlyList<SourceRow> Head { get; }

        /// <param name="fields">Null for records without a header: every field the first rows have.</param>
        /// <param name="rows">The rows, in the source's order.</param>
        /// <param name="owned">Closed with the records, such as the file they are read from.</param>
        public static async Task<SourceRecords> OpenAsync(
            IReadOnlyList<string>? fields, IAsyncEnumerable<SourceRow> rows, IAsyncDisposable? owned = null)
        {
            var rest = rows.GetAsyncEnumerator();
            try
            {
                var head = new List<SourceRow>();
                while (head.Count < SourcePageSize && await rest.MoveNextAsync())
                    head.Add(rest.Current);
                fields ??= head.SelectMany(r => r.Values.Keys).Distinct(StringComparer.Ordinal).ToList();
                return new SourceRecords(fields, head, rest, owned);
            }
            catch
            {
                await rest.DisposeAsync();
                throw;
            }
        }

        public async IAsyncEnumerable<SourceRow> AllAsync()
        {
            foreach (var row in Head)
                yield return row;
            while (await _rest.MoveNextAsync())
                yield return _rest.Current;
        }

        public async ValueTask DisposeAsync()
        {
            await _rest.DisposeAsync();
            if (_owned is not null)
                await _owned.DisposeAsync();
        }
    }

    private async Task<SourceRecords> ReadSourceAsync(DataTableSourceDto source, CancellationToken cancellationToken)
    {
        // A Google Sheet with no connection: read it through its "anyone with the link" share.
        if (source.Type == DataTableSourceTypes.GoogleSheets && source.ConnectorId is null)
        {
            if (string.IsNullOrWhiteSpace(source.FilePath))
                throw new ArgumentException("Paste the link of the Google Sheet.");
            var (content, fileName) = await GoogleSheetsLinkReader.ReadAsync(_httpClientFactory, source.FilePath, cancellationToken);
            return await ReadFileAsync(content, fileName, null);
        }

        if (source.ConnectorId is not { } connectorId)
            throw new ArgumentException("Choose a connection.");

        if (DataTableSourceTypes.IsFile(source.Type))
        {
            if (string.IsNullOrWhiteSpace(source.FilePath))
                throw new ArgumentException(source.Type == DataTableSourceTypes.GoogleSheets
                    ? "Paste the link of the Google Sheet."
                    : "Choose an Excel or CSV file.");
            var (content, _, fileName) = await _connectors.DownloadFileAsync(connectorId, source.FilePath, cancellationToken);
            var name = string.IsNullOrWhiteSpace(fileName) ? source.FilePath : fileName;
            return await ReadFileAsync(content, name, source.SheetName);
        }

        if (source.Type == DataTableSourceTypes.QuickBooks)
            return await SourceRecords.OpenAsync(null, QuickBooksRowsAsync(connectorId, source.Entity ?? "Customer", cancellationToken));

        if (source.Type == DataTableSourceTypes.SapXsuaa)
            return await SourceRecords.OpenAsync(null, SapRowsAsync(connectorId, cancellationToken));

        throw new ArgumentException("Tables can't read from this connection yet.");
    }

    /// <summary>An .xlsx or .csv file: first row is the field names. The stream is closed with the records.</summary>
    private static async Task<SourceRecords> ReadFileAsync(Stream content, string fileName, string? sheetName)
    {
        try
        {
            var sheet = TabularFileReader.Open(content, fileName, string.IsNullOrWhiteSpace(sheetName) ? null : sheetName.Trim());
            var headers = UniqueNames(sheet.Headers);
            return await SourceRecords.OpenAsync(headers, Rows(sheet.Rows, headers), content);
        }
        catch (Exception ex)
        {
            await content.DisposeAsync();
            if (IsBadFile(ex))
                throw new ArgumentException("The file could not be read. Save it again as Excel (.xlsx) or CSV, then try again.", ex);
            throw;
        }

        static async IAsyncEnumerable<SourceRow> Rows(IEnumerable<IReadOnlyList<string?>> rows, List<string> headers)
        {
            await Task.CompletedTask;
            foreach (var row in rows)
            {
                var values = new Dictionary<string, string?>(headers.Count, StringComparer.Ordinal);
                for (var i = 0; i < headers.Count; i++)
                    values[headers[i]] = row[i];
                yield return new SourceRow(null, values);
            }
        }
    }

    private async IAsyncEnumerable<SourceRow> QuickBooksRowsAsync(
        Guid connectorId, string entity, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (var start = 1; ; start += SourcePageSize)
        {
            List<(string Id, Dictionary<string, string?> Fields)> page;
            if (entity is "Customer" or "Vendor" or "Item")
            {
                var result = await _connectors.ListQuickBooksMastersAsync(connectorId, entity, SourcePageSize, cancellationToken, start);
                page = result.Items
                    .Select(i => (i.Id, FlattenJson(i.RawJson, new Dictionary<string, string?>
                    {
                        ["Id"] = i.Id,
                        ["DisplayName"] = i.DisplayName,
                        ["Email"] = i.Email,
                        ["Active"] = i.Active ? "true" : "false",
                    })))
                    .ToList();
            }
            else
            {
                var result = await _connectors.ListQuickBooksDocumentsAsync(connectorId, entity, SourcePageSize, cancellationToken, start);
                page = result.Items
                    .Select(i => (i.Id, FlattenJson(i.RawJson, new Dictionary<string, string?>
                    {
                        ["Id"] = i.Id,
                        ["DocNumber"] = i.DocNumber,
                        ["TxnDate"] = i.TxnDate,
                        ["TotalAmt"] = i.TotalAmount?.ToString(CultureInfo.InvariantCulture),
                        ["PartyName"] = i.CustomerVendorName,
                        ["Status"] = i.Status,
                    })))
                    .ToList();
            }

            // A record added while reading moves the pages along: skip the ones already read.
            foreach (var (id, fields) in page)
                if (seen.Add(id))
                    yield return new SourceRow(id, fields);
            if (page.Count < SourcePageSize)
                yield break;
        }
    }

    private async IAsyncEnumerable<SourceRow> SapRowsAsync(
        Guid connectorId, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (var skip = 0; ;)
        {
            var page = await _connectors.ListSapPurchaseOrdersAsync(connectorId, skip, SourcePageSize, cancellationToken);
            var fresh = 0;
            foreach (var po in page)
            {
                if (!string.IsNullOrEmpty(po.PoNumber) && !seen.Add(po.PoNumber))
                    continue;
                fresh++;
                yield return new SourceRow(po.PoNumber, FlattenJson(po.RawJson, new Dictionary<string, string?>
                {
                    ["PoNumber"] = po.PoNumber,
                    ["Vendor"] = po.Vendor,
                    ["VendorName"] = po.VendorName,
                    ["PoDate"] = po.PoDate,
                    ["PoAmount"] = po.PoAmount?.ToString(CultureInfo.InvariantCulture),
                    ["Currency"] = po.Currency,
                    ["CompanyCode"] = po.CompanyCode,
                    ["PurchasingOrganization"] = po.PurchasingOrganization,
                    ["Status"] = po.Status,
                }));
            }

            // Some SAP services give fewer than asked for, so the end is a page with nothing new.
            if (fresh == 0)
                yield break;
            skip += page.Count;
        }
    }
}

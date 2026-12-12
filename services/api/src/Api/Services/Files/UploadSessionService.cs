using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.Options;
using SaaSApp.MultiTenancy;

namespace SaaSApp.Api.Services.Files;

/// <summary>
/// Upload sessions (design 7.4, 8, 9.4): the MCP server's <c>file_upload_*</c> tools. A session gives a signed, single-use
/// URL that takes exactly the declared bytes (checked against the declared SHA-256), then <see cref="FinishAsync"/> files the
/// bytes into a target through the service the web app's own upload uses. The model never carries file contents: the
/// coding agent's shell sends them with <c>curl</c>.
/// </summary>
public sealed partial class UploadSessionService : IStagedUploads
{
    /// <summary>Targets that others see or act on at once: finishing into them needs the person's confirmation.</summary>
    private static readonly IReadOnlyDictionary<string, string> LiveTargets = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        [UploadPurposes.RequestAttachment] = "The file is added to the request at once; everyone working on the request sees it.",
        [UploadPurposes.RequestAttachmentVersion] = "The attachment is replaced by this file as a new version at once; everyone working on the request sees it.",
        [UploadPurposes.FormMasterFile] = "The rows of this file are imported into the form at once; everyone using the form sees them.",
        [UploadPurposes.ConnectorDrive] = "The file is sent to the connected outside storage at once: it leaves EZOFIS.",
    };

    /// <summary>The sentence the person confirms for a live target; null when the target is not live.</summary>
    private static string? LiveMessage(string kind, JsonElement target)
    {
        if (kind == UploadPurposes.DataTableImport)
            return target.TryGetProperty("mode", out var mode) && mode.ValueKind == JsonValueKind.String
                   && string.Equals(mode.GetString(), "REPLACE", StringComparison.OrdinalIgnoreCase)
                ? "Every row of the data table is removed and replaced by the rows of this file at once; forms that look up the table see the change, and the old rows cannot be brought back."
                : "The rows of this file are added to the data table at once; forms that look up the table see them.";
        return LiveTargets.TryGetValue(kind, out var message) ? message : null;
    }

    private const int SweepPerCall = 10;

    private readonly IUploadSessionStore _store;
    private readonly IUploadStagingStorage _storage;
    private readonly IUploadTargetFinisher _finisher;
    private readonly FileLinkTokens _tokens;
    private readonly ITenantConnectionStringResolver _tenants;
    private readonly IOptionsMonitor<FilesOptions> _options;
    private readonly TimeProvider _clock;
    private readonly ILogger<UploadSessionService> _logger;

    public UploadSessionService(
        IUploadSessionStore store,
        IUploadStagingStorage storage,
        IUploadTargetFinisher finisher,
        FileLinkTokens tokens,
        ITenantConnectionStringResolver tenants,
        IOptionsMonitor<FilesOptions> options,
        ILogger<UploadSessionService> logger,
        TimeProvider? clock = null)
    {
        _store = store;
        _storage = storage;
        _finisher = finisher;
        _tokens = tokens;
        _tenants = tenants;
        _options = options;
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
    }

    private DateTime Now => _clock.GetUtcNow().UtcDateTime;

    // ------------------------------------------------------------------------------------------------ start

    /// <summary><c>POST /api/files/uploads</c>: a session and its signed upload URL under <paramref name="publicBase"/>.</summary>
    public async Task<FilesOutcome> StartAsync(FilesCaller caller, StartUploadRequest request, string publicBase, CancellationToken ct)
    {
        var purpose = (request.Purpose ?? "").Trim();
        if (!UploadPurposes.IsKnown(purpose))
            return FilesOutcome.Invalid($"purpose must be one of: {string.Join(", ", UploadPurposes.All)}.");

        var fileName = CleanFileName(request.FileName);
        if (fileName is null)
            return FilesOutcome.Invalid("file_name is required: the file's name with its extension, at most 255 characters.");

        if (request.SizeBytes is not { } size || size <= 0)
            return FilesOutcome.Invalid("size_bytes is required: the exact size of the file in bytes (more than 0).");
        var max = UploadPurposes.MaxBytes(purpose);
        if (size > max)
            return FilesOutcome.Error(StatusCodes.Status413PayloadTooLarge, "upload_too_large",
                $"Files for {purpose} can be at most {max} bytes; this one is {size}.", new { max_bytes = max });

        string? sha = null;
        if (!string.IsNullOrWhiteSpace(request.Sha256))
        {
            sha = request.Sha256.Trim().ToLowerInvariant();
            if (!Sha256Pattern().IsMatch(sha))
                return FilesOutcome.Invalid("sha256 must be the file's SHA-256 as 64 hex characters.");
        }

        var contentType = (request.ContentType ?? "").Trim();
        if (contentType.Length == 0)
            contentType = GuessContentType(fileName);
        else if (contentType.Length > 200 || !ContentTypePattern().IsMatch(contentType))
            return FilesOutcome.Invalid("content_type must look like \"application/pdf\".");

        await _store.EnsureSchemaAsync(caller.TenantId, caller.Connection, ct);
        await SweepQuietlyAsync(caller.TenantId, caller.Connection, SweepPerCall, ct);

        var options = _options.CurrentValue;
        var open = await _store.CountOpenAsync(caller.Connection, caller.UserId, Now, ct);
        if (open >= options.MaxOpenUploadsPerUser)
            return FilesOutcome.Error(StatusCodes.Status429TooManyRequests, "too_many_uploads",
                $"You have {open} uploads open. Finish or cancel some (file_upload_cancel) or wait until they expire.");

        var now = Now;
        var id = Guid.NewGuid();
        var chunkBytes = size > options.SinglePutMaxBytes ? Math.Max(1024 * 1024, options.ChunkBytes) : 0;
        var expires = now.AddMinutes(Math.Clamp(options.UploadMinutes, 5, 24 * 60));
        var session = new UploadSession(
            id, caller.UserId, caller.Email, purpose, fileName, contentType, size, sha, UploadStates.Waiting, 0, null, chunkBytes,
            $"mcp-uploads/{now:yyyy}/{now:MM}/{now:dd}/{id:N}", caller.Via, null, null, null, null, now, expires, null, null, null);
        await _store.InsertAsync(caller.Connection, session, ct);

        var token = _tokens.CreateUpload(new UploadToken(caller.TenantId, id, caller.UserId, new DateTimeOffset(expires, TimeSpan.Zero)));
        var putUrl = $"{publicBase.TrimEnd('/')}/api/files/u/{token}";
        _logger.LogInformation(
            "Upload {UploadId} started for {Purpose}: {Size} bytes{Chunked} {Via}", id, purpose, size, chunkBytes > 0 ? " (chunked)" : "", caller.Via);

        return FilesOutcome.Created(new Dictionary<string, object?>
        {
            ["upload_id"] = id,
            ["purpose"] = purpose,
            ["file_name"] = fileName,
            ["put_url"] = putUrl,
            ["method"] = "PUT",
            ["headers"] = new Dictionary<string, string> { ["Content-Type"] = chunkBytes > 0 ? "application/octet-stream" : contentType },
            ["expires_at"] = expires,
            ["max_bytes"] = size,
            ["chunked"] = chunkBytes > 0
                ? new { chunk_bytes = chunkBytes, chunks = session.TotalChunks, url_template = putUrl + "?chunk={n}" }
                : null,
        });
    }

    // ------------------------------------------------------------------------------------------------ receive (anonymous)

    /// <summary>
    /// <c>PUT /api/files/u/{token}</c> (no key: the token is the authorization). One PUT takes the whole file; a chunked
    /// upload takes <c>?chunk=n</c> (0-based) for every chunk, in any order, and is received when the last one arrives.
    /// </summary>
    public async Task<FilesOutcome> ReceiveAsync(string token, int? chunk, Stream body, long? contentLength, CancellationToken ct)
    {
        if (!_tokens.TryReadUpload(token, out var t) || t is null)
            return FilesOutcome.Error(StatusCodes.Status404NotFound, "upload_link_invalid", "This upload link is not valid or has expired. Start a new upload.");

        var connection = await _tenants.GetConnectionStringAsync(t.TenantId, ct);
        if (string.IsNullOrWhiteSpace(connection))
            return FilesOutcome.Error(StatusCodes.Status404NotFound, "upload_link_invalid", "This upload link is not valid or has expired. Start a new upload.");
        await _store.EnsureSchemaAsync(t.TenantId, connection, ct);

        var s = await _store.GetAsync(connection, t.UploadId, ct);
        if (s is null || s.UserId != t.UserId)
            return FilesOutcome.Error(StatusCodes.Status404NotFound, "upload_link_invalid", "This upload link is not valid or has expired. Start a new upload.");

        return s.Chunked
            ? await ReceiveChunkAsync(t.TenantId, connection, s, chunk, body, ct)
            : await ReceiveWholeAsync(t.TenantId, connection, s, chunk, body, contentLength, ct);
    }

    private async Task<FilesOutcome> ReceiveWholeAsync(
        Guid tenantId, string connection, UploadSession s, int? chunk, Stream body, long? contentLength, CancellationToken ct)
    {
        if (chunk is not null)
            return FilesOutcome.Invalid("This upload takes the whole file in one PUT, without ?chunk=.");
        if (contentLength is { } declared && declared > s.SizeBytes)
        {
            await _store.RejectAsync(connection, s.Id, $"Sent {declared} bytes, declared {s.SizeBytes}.", Now, ct);
            return TooLarge(s);
        }

        if (!await _store.TryMoveAsync(connection, s.Id, [UploadStates.Waiting], UploadStates.Receiving, Now, ct))
            return await StateRefusalAsync(connection, s.Id, ct);

        var metered = new MeteredReadStream(body, s.SizeBytes, hash: s.Sha256 is not null);
        long written;
        try
        {
            written = await _storage.WriteAsync(tenantId, s.StoragePath, metered, s.ContentType, ct);
        }
        catch (UploadTooLargeException)
        {
            await _storage.DeleteAsync(tenantId, s.StoragePath, CancellationToken.None);
            await _store.RejectAsync(connection, s.Id, $"More than the declared {s.SizeBytes} bytes were sent.", Now, CancellationToken.None);
            return TooLarge(s);
        }
        catch (Exception ex) when (ex is IOException or OperationCanceledException or BadHttpRequestException)
        {
            // The connection broke: nothing usable was stored, the same URL can be used again.
            await _storage.DeleteAsync(tenantId, s.StoragePath, CancellationToken.None);
            await _store.TryMoveAsync(connection, s.Id, [UploadStates.Receiving], UploadStates.Waiting, Now, CancellationToken.None);
            _logger.LogInformation("Upload {UploadId}: the transfer broke off ({Error}); it can be sent again.", s.Id, ex.GetType().Name);
            return FilesOutcome.Error(StatusCodes.Status400BadRequest, "upload_interrupted", "The transfer broke off. Send the file again with the same URL.");
        }

        if (metered.BytesRead != s.SizeBytes || written != s.SizeBytes)
        {
            await _storage.DeleteAsync(tenantId, s.StoragePath, CancellationToken.None);
            await _store.RejectAsync(connection, s.Id, $"Received {metered.BytesRead} bytes, declared {s.SizeBytes}.", Now, CancellationToken.None);
            return FilesOutcome.Error(StatusCodes.Status422UnprocessableEntity, "size_mismatch",
                $"Received {metered.BytesRead} bytes but {s.SizeBytes} were declared. Start a new upload with the file's exact size.");
        }

        bool? shaOk = null;
        if (s.Sha256 is not null)
        {
            shaOk = string.Equals(metered.Sha256Hex(), s.Sha256, StringComparison.Ordinal);
            if (shaOk == false)
            {
                await _storage.DeleteAsync(tenantId, s.StoragePath, CancellationToken.None);
                await _store.RejectAsync(connection, s.Id, "The SHA-256 of the bytes is not the declared one.", Now, CancellationToken.None);
                return FilesOutcome.Error(StatusCodes.Status422UnprocessableEntity, "sha256_mismatch",
                    "The file that arrived is not the one declared (SHA-256 differs). Start a new upload.");
            }
        }

        await _store.MarkReceivedAsync(connection, s.Id, written, shaOk, Now, CancellationToken.None);
        return FilesOutcome.Ok(new { upload_id = s.Id, state = UploadStates.Received, received_bytes = written, sha256_ok = shaOk });
    }

    private async Task<FilesOutcome> ReceiveChunkAsync(Guid tenantId, string connection, UploadSession s, int? chunk, Stream body, CancellationToken ct)
    {
        var total = s.TotalChunks;
        if (chunk is not { } index || index < 0 || index >= total)
            return FilesOutcome.Invalid($"This upload is chunked: send each part with ?chunk=n, n from 0 to {total - 1} ({s.ChunkBytes} bytes each, the last one shorter).");

        if (!await _store.TryMoveAsync(connection, s.Id, [UploadStates.Waiting, UploadStates.Receiving], UploadStates.Receiving, Now, ct))
            return await StateRefusalAsync(connection, s.Id, ct);

        var expected = UploadStagingStorage.ExpectedChunkSize(index, total, s.ChunkBytes, s.SizeBytes);
        var metered = new MeteredReadStream(body, expected, hash: false);
        try
        {
            await _storage.WriteChunkAsync(tenantId, s.StoragePath, index, s.ChunkBytes, metered, ct);
        }
        catch (UploadTooLargeException)
        {
            return FilesOutcome.Error(StatusCodes.Status413PayloadTooLarge, "chunk_too_large", $"Chunk {index} must be exactly {expected} bytes.");
        }
        catch (Exception ex) when (ex is IOException or OperationCanceledException or BadHttpRequestException)
        {
            return FilesOutcome.Error(StatusCodes.Status400BadRequest, "upload_interrupted", $"The transfer of chunk {index} broke off. Send it again.");
        }

        if (metered.BytesRead != expected)
            return FilesOutcome.Error(StatusCodes.Status422UnprocessableEntity, "chunk_size_mismatch",
                $"Chunk {index} must be exactly {expected} bytes; {metered.BytesRead} arrived. Send it again.");

        return await TryCompleteChunksAsync(tenantId, connection, s, ct)
            ?? FilesOutcome.Ok(new { upload_id = s.Id, state = UploadStates.Receiving, chunk = index, chunks_total = total });
    }

    /// <summary>When every chunk is stored: joins them, checks the SHA-256 and marks the upload received. Null while chunks are missing.</summary>
    private async Task<FilesOutcome?> TryCompleteChunksAsync(Guid tenantId, string connection, UploadSession s, CancellationToken ct)
    {
        var have = await _storage.ListChunksAsync(tenantId, s.StoragePath, s.ChunkBytes, s.SizeBytes, ct);
        if (have.Count < s.TotalChunks)
            return null;

        long length;
        try
        {
            length = await _storage.CommitChunksAsync(tenantId, s.StoragePath, s.ChunkBytes, s.SizeBytes, s.ContentType, ct);
        }
        catch (UploadChunksMissingException)
        {
            // Another request joined them a moment ago.
            return null;
        }

        bool? shaOk = null;
        if (s.Sha256 is not null)
        {
            await using var read = await _storage.OpenReadAsync(tenantId, s.StoragePath, ct);
            using var sha = System.Security.Cryptography.SHA256.Create();
            shaOk = string.Equals(Convert.ToHexString(await sha.ComputeHashAsync(read, ct)).ToLowerInvariant(), s.Sha256, StringComparison.Ordinal);
            if (shaOk == false)
            {
                await _storage.DeleteAsync(tenantId, s.StoragePath, CancellationToken.None);
                await _store.RejectAsync(connection, s.Id, "The SHA-256 of the joined chunks is not the declared one.", Now, CancellationToken.None);
                return FilesOutcome.Error(StatusCodes.Status422UnprocessableEntity, "sha256_mismatch",
                    "The file that arrived is not the one declared (SHA-256 differs). Start a new upload.");
            }
        }

        if (length != s.SizeBytes)
        {
            await _storage.DeleteAsync(tenantId, s.StoragePath, CancellationToken.None);
            await _store.RejectAsync(connection, s.Id, $"Joined {length} bytes, declared {s.SizeBytes}.", Now, CancellationToken.None);
            return FilesOutcome.Error(StatusCodes.Status422UnprocessableEntity, "size_mismatch", "The joined chunks do not have the declared size. Start a new upload.");
        }

        await _store.MarkReceivedAsync(connection, s.Id, length, shaOk, Now, CancellationToken.None);
        return FilesOutcome.Ok(new { upload_id = s.Id, state = UploadStates.Received, received_bytes = length, sha256_ok = shaOk });
    }

    // ------------------------------------------------------------------------------------------------ status, finish, cancel

    /// <summary><c>GET /api/files/uploads/{id}</c>: the upload's state, for its owner only.</summary>
    public async Task<FilesOutcome> StatusAsync(FilesCaller caller, Guid id, CancellationToken ct)
    {
        var s = await OwnAsync(caller, id, ct);
        if (s is null)
            return FilesOutcome.NotFound();

        object? chunks = null;
        if (s.Chunked && s.State is UploadStates.Waiting or UploadStates.Receiving && !Expired(s))
        {
            if (await TryCompleteChunksAsync(caller.TenantId, caller.Connection, s, ct) is not null)
                s = await _store.GetAsync(caller.Connection, id, ct) ?? s;
            else
            {
                var have = await _storage.ListChunksAsync(caller.TenantId, s.StoragePath, s.ChunkBytes, s.SizeBytes, ct);
                chunks = new { received = have.Count, total = s.TotalChunks, missing = Enumerable.Range(0, s.TotalChunks).Except(have).Take(50).ToList() };
            }
        }

        return FilesOutcome.Ok(StatusBody(s, chunks));
    }

    /// <summary>
    /// <c>POST /api/files/uploads/{id}/finish</c>: files the received bytes into the target. A target others see at once needs
    /// <c>confirm_live: true</c> (the MCP server sets it only after the person confirmed). Finishing twice answers the first result.
    /// </summary>
    public async Task<FilesOutcome> FinishAsync(FilesCaller caller, Guid id, FinishUploadRequest request, CancellationToken ct)
    {
        var s = await OwnAsync(caller, id, ct);
        if (s is null)
            return FilesOutcome.NotFound();

        if (s.State == UploadStates.Finished)
            return FilesOutcome.Ok(FinishedBody(s, alreadyFinished: true));

        if (s.Chunked && s.State is UploadStates.Waiting or UploadStates.Receiving && !Expired(s)
            && await TryCompleteChunksAsync(caller.TenantId, caller.Connection, s, ct) is { } completed)
        {
            if (!completed.IsSuccess)
                return completed;
            s = await _store.GetAsync(caller.Connection, id, ct) ?? s;
        }

        if (s.State != UploadStates.Received || Expired(s))
            return StateRefusal(s);

        if (request.Target is not { ValueKind: JsonValueKind.Object } target
            || !target.TryGetProperty("kind", out var kindEl) || kindEl.ValueKind != JsonValueKind.String)
            return FilesOutcome.Invalid($"target is required: an object with kind ({string.Join(", ", UploadPurposes.TargetKinds)}) and its ids.");

        var kind = kindEl.GetString()!;
        if (!UploadPurposes.TargetKinds.Contains(kind, StringComparer.Ordinal))
            return FilesOutcome.Invalid($"target.kind must be one of: {string.Join(", ", UploadPurposes.TargetKinds)}.");
        if (!UploadPurposes.Fits(s.Purpose, kind))
            return FilesOutcome.Invalid($"This upload was started for {s.Purpose}; finish it with target kind {UploadPurposes.TargetKindOf(s.Purpose)}.");

        if (LiveMessage(kind, target) is { } liveMessage && request.ConfirmLive != true)
            return FilesOutcome.Error(StatusCodes.Status409Conflict, "target_is_live", liveMessage);

        if (!await _store.TryMoveAsync(caller.Connection, s.Id, [UploadStates.Received], "finishing", Now, ct))
            return FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_busy", "This upload is being finished by another call. Check file_upload_status.");

        FinishResult result;
        try
        {
            await using var content = await _storage.OpenReadAsync(caller.TenantId, s.StoragePath, ct);
            result = await _finisher.FinishAsync(caller, kind, target, new UploadedFile(s.Id, s.FileName, s.ContentType, s.SizeBytes, content), ct);
        }
        catch (Exception ex)
        {
            await _store.TryMoveAsync(caller.Connection, s.Id, ["finishing"], UploadStates.Received, Now, CancellationToken.None);
            if (ex is OperationCanceledException && ct.IsCancellationRequested)
                throw;
            _logger.LogError(ex, "Upload {UploadId}: finishing into {Kind} failed.", s.Id, kind);
            return FilesOutcome.Error(StatusCodes.Status500InternalServerError, "finish_failed",
                "The file could not be filed into the target. Nothing was changed; the upload can be finished again.");
        }

        if (result.Refusal is not null || result.Body is null)
        {
            await _store.TryMoveAsync(caller.Connection, s.Id, ["finishing"], UploadStates.Received, Now, CancellationToken.None);
            return result.Refusal ?? FilesOutcome.Error(StatusCodes.Status500InternalServerError, "finish_failed", "The file could not be filed into the target.");
        }

        var body = result.Body;
        body["target"] = kind;
        var staged = kind == UploadPurposes.Staged;
        if (staged)
            body["staged_id"] = s.Id;
        var stagedUntil = Now.AddHours(Math.Clamp(_options.CurrentValue.StagedHours, 1, 24 * 7));
        await _store.MarkFinishedAsync(caller.Connection, s.Id, JsonSerializer.Serialize(body), staged ? stagedUntil : s.ExpiresAtUtc, Now, CancellationToken.None);

        if (!staged)
        {
            // The target keeps its own copy now.
            await _storage.DeleteAsync(caller.TenantId, s.StoragePath, CancellationToken.None);
            await _store.MarkBytesRemovedAsync(caller.Connection, s.Id, Now, CancellationToken.None);
        }

        _logger.LogInformation("Upload {UploadId} finished into {Kind} {Via}", s.Id, kind, caller.Via);
        var finished = await _store.GetAsync(caller.Connection, s.Id, CancellationToken.None) ?? s;
        return FilesOutcome.Ok(FinishedBody(finished, alreadyFinished: false));
    }

    /// <summary><c>DELETE /api/files/uploads/{id}</c>: drops an upload that was not finished, with its bytes.</summary>
    public async Task<FilesOutcome> CancelAsync(FilesCaller caller, Guid id, CancellationToken ct)
    {
        var s = await OwnAsync(caller, id, ct);
        if (s is null)
            return FilesOutcome.NotFound();
        if (s.State is UploadStates.Cancelled or UploadStates.Expired or UploadStates.Rejected)
            return FilesOutcome.Ok(new { upload_id = s.Id, cancelled = true, state = s.State });
        if (s.State is UploadStates.Finished or "finishing")
            return FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_used",
                "This upload was already filed into its target; cancelling cannot undo that.");

        // Also when it has just expired: the bytes go either way.
        await _store.CancelAsync(caller.Connection, s.Id, Now, ct);
        await _storage.DeleteAsync(caller.TenantId, s.StoragePath, CancellationToken.None);
        await _store.MarkBytesRemovedAsync(caller.Connection, s.Id, Now, CancellationToken.None);
        return FilesOutcome.Ok(new { upload_id = s.Id, cancelled = true, state = UploadStates.Cancelled });
    }

    // ------------------------------------------------------------------------------------------------ staged uploads (N-05)

    public async Task<(StagedUpload? Upload, FilesOutcome? Error)> OpenStagedUploadAsync(
        Guid tenantId, string connection, Guid userId, Guid uploadId, CancellationToken ct)
    {
        await _store.EnsureSchemaAsync(tenantId, connection, ct);
        var s = await _store.GetAsync(connection, uploadId, ct);
        if (s is null || s.UserId != userId)
            return (null, FilesOutcome.Error(StatusCodes.Status404NotFound, "not_found", $"No upload {uploadId} of yours."));
        if (UploadPurposes.TargetKindOf(s.Purpose) != UploadPurposes.Staged)
            return (null, FilesOutcome.Invalid($"Upload {uploadId} was started for {s.Purpose}, not as a staged file (purpose staged, request_start or ocr)."));
        if (s.State != UploadStates.Finished)
            return (null, FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_not_finished",
                $"Upload {uploadId} is {s.State}. Send the file, then call file_upload_finish with target {{\"kind\": \"staged\"}}."));
        if (s.UsedAtUtc is not null)
            return (null, FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_used", $"Upload {uploadId} was already used ({s.UsedBy}). Upload the file again."));
        if (Expired(s) || s.BytesRemovedAtUtc is not null)
            return (null, FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_expired", $"Upload {uploadId} has expired. Upload the file again."));

        var path = s.StoragePath;
        return (new StagedUpload(s.Id, s.FileName, s.ContentType, s.SizeBytes, s.Sha256, c => _storage.OpenReadAsync(tenantId, path, c)), null);
    }

    public async Task<bool> MarkStagedUploadUsedAsync(Guid tenantId, string connection, Guid uploadId, string usedBy, CancellationToken ct)
    {
        await _store.EnsureSchemaAsync(tenantId, connection, ct);
        return await _store.MarkUsedAsync(connection, uploadId, usedBy, Now, ct);
    }

    // ------------------------------------------------------------------------------------------------ clean-up

    /// <summary>Removes the bytes of uploads that ended (expired, cancelled, rejected, finished into a target) and old rows.</summary>
    public async Task<int> SweepAsync(Guid tenantId, string connection, int limit, CancellationToken ct)
    {
        await _store.EnsureSchemaAsync(tenantId, connection, ct);
        var now = Now;
        var rows = await _store.ListSweepableAsync(connection, now, limit, ct);
        foreach (var s in rows)
        {
            await _storage.DeleteAsync(tenantId, s.StoragePath, ct);
            await _store.MarkBytesRemovedAsync(connection, s.Id, now, ct);
        }

        await _store.DeleteOldAsync(connection, now.AddDays(-30), ct);
        return rows.Count;
    }

    private async Task SweepQuietlyAsync(Guid tenantId, string connection, int limit, CancellationToken ct)
    {
        try
        {
            await SweepAsync(tenantId, connection, limit, ct);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "Upload clean-up failed for one organization; it runs again with the next upload and every hour.");
        }
    }

    // ------------------------------------------------------------------------------------------------ helpers

    private async Task<UploadSession?> OwnAsync(FilesCaller caller, Guid id, CancellationToken ct)
    {
        await _store.EnsureSchemaAsync(caller.TenantId, caller.Connection, ct);
        var s = await _store.GetAsync(caller.Connection, id, ct);
        // Someone else's upload looks the same as none at all.
        return s is not null && s.UserId == caller.UserId ? s : null;
    }

    private bool Expired(UploadSession s) => s.ExpiresAtUtc <= Now;

    private static FilesOutcome TooLarge(UploadSession s) =>
        FilesOutcome.Error(StatusCodes.Status413PayloadTooLarge, "upload_too_large",
            $"More than the declared {s.SizeBytes} bytes were sent. Start a new upload with the file's exact size.");

    private async Task<FilesOutcome> StateRefusalAsync(string connection, Guid id, CancellationToken ct)
    {
        var now = await _store.GetAsync(connection, id, ct);
        return now is null ? FilesOutcome.NotFound() : StateRefusal(now);
    }

    private FilesOutcome StateRefusal(UploadSession s)
    {
        if (Expired(s) && s.State is not UploadStates.Finished)
            return FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_expired", "This upload has expired. Start a new upload.");
        return s.State switch
        {
            UploadStates.Waiting => FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_not_received",
                "The file has not arrived yet. Run the curl command from file_upload_start first."),
            UploadStates.Receiving => FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_in_progress",
                s.Chunked ? "Not every chunk has arrived yet. Check file_upload_status for the missing ones." : "The file is still arriving."),
            UploadStates.Received => FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_used",
                "The file has already arrived; this URL takes it only once. Finish the upload with file_upload_finish."),
            UploadStates.Finished or "finishing" => FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_used",
                "This upload was already filed into its target."),
            UploadStates.Rejected => FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_rejected",
                $"This upload was refused ({s.Problem ?? "the bytes broke a rule"}). Start a new upload."),
            UploadStates.Cancelled => FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_cancelled", "This upload was cancelled. Start a new upload."),
            _ => FilesOutcome.Error(StatusCodes.Status409Conflict, "upload_expired", "This upload has expired. Start a new upload."),
        };
    }

    private Dictionary<string, object?> StatusBody(UploadSession s, object? chunks)
    {
        var open = UploadStates.Open.Contains(s.State);
        return new Dictionary<string, object?>
        {
            ["upload_id"] = s.Id,
            ["state"] = open && Expired(s) ? UploadStates.Expired : s.State == "finishing" ? UploadStates.Received : s.State,
            ["purpose"] = s.Purpose,
            ["file_name"] = s.FileName,
            ["size_bytes"] = s.SizeBytes,
            ["received_bytes"] = s.ReceivedBytes,
            ["sha256_ok"] = s.Sha256Ok,
            ["expires_at"] = DateTime.SpecifyKind(s.ExpiresAtUtc, DateTimeKind.Utc),
            ["chunks"] = chunks,
            ["problem"] = s.State == UploadStates.Rejected ? s.Problem : null,
            ["result"] = s.ResultJson is null ? null : JsonSerializer.Deserialize<JsonElement>(s.ResultJson),
            ["used"] = s.UsedAtUtc is not null ? true : null,
        };
    }

    private static Dictionary<string, object?> FinishedBody(UploadSession s, bool alreadyFinished)
    {
        var body = new Dictionary<string, object?>();
        if (s.ResultJson is not null)
        {
            foreach (var p in JsonSerializer.Deserialize<JsonElement>(s.ResultJson).EnumerateObject())
                body[p.Name] = p.Value;
        }

        body["upload_id"] = s.Id;
        body["file"] = new { name = s.FileName, size = s.SizeBytes, content_type = s.ContentType };
        if (alreadyFinished)
            body["already_finished"] = true;
        return body;
    }

    /// <summary>The name without any folder part or control characters, at most 255 characters; null when nothing is left.</summary>
    public static string? CleanFileName(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        var name = raw.Replace('\\', '/').Split('/').Last();
        name = new string(name.Where(c => !char.IsControl(c)).ToArray()).Trim().Trim('.');
        if (name.Length == 0)
            return null;
        return name.Length <= 255 ? name : name[..255];
    }

    private static readonly FileExtensionContentTypeProvider ContentTypes = new();

    private static string GuessContentType(string fileName) =>
        ContentTypes.TryGetContentType(fileName, out var type) ? type : "application/octet-stream";

    [GeneratedRegex("^[0-9a-f]{64}$")]
    private static partial Regex Sha256Pattern();

    [GeneratedRegex(@"^[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+(\s*;\s*[A-Za-z0-9_-]+=[A-Za-z0-9_.""-]+)?$")]
    private static partial Regex ContentTypePattern();
}

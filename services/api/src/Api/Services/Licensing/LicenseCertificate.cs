using PdfSharp.Drawing;
using PdfSharp.Fonts;
using PdfSharp.Pdf;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>One line of the entitlement table: what is licensed, measured how, how many, for which term.</summary>
public sealed record LicenseEntitlementLine(string Item, string Edition, string Metric, string Quantity, string Term);

/// <summary>What the License Certificate shows. Plain strings, already formatted for people.</summary>
public sealed record LicenseCertificateModel(
    string CertificateNo,
    string IssueDate,
    string LicensedTo,
    string LegalEntity,
    string CustomerId,
    string Deployment,
    string DeploymentId,
    string? AdminContact,
    IReadOnlyList<LicenseEntitlementLine> Entitlements,
    string Features,
    string KeyType,
    string ActivationCode,
    string? ApplyBy,
    string? OrderRef,
    string IssuedBy,
    string? ApprovedBy,
    string SigningKey,
    string Fingerprint);

/// <summary>
/// The License Certificate PDF sent with every key, laid out like the entitlement documents software vendors issue
/// (IBM Proof of Entitlement, Kaspersky license certificate): portrait A4 on EZOFIS letterhead, certificate number and
/// issue date, the licensee, an entitlement table (product, edition, metric, quantity, term), the license key, the
/// terms of use and the issuer with its digital signature. A summary of the signed key, which stays the controlling record.
/// </summary>
public static class LicenseCertificate
{
    private static readonly XColor Brand = XColor.FromArgb(91, 61, 245);
    private static readonly XColor BrandDark = XColor.FromArgb(52, 31, 151);
    private static readonly XColor Ink = XColor.FromArgb(17, 24, 39);
    private static readonly XColor Body = XColor.FromArgb(55, 65, 81);
    private static readonly XColor Quiet = XColor.FromArgb(107, 114, 128);
    private static readonly XColor Line = XColor.FromArgb(229, 231, 235);
    private static readonly XColor HeadFill = XColor.FromArgb(243, 241, 255);
    private static readonly XColor Zebra = XColor.FromArgb(249, 250, 251);
    private static readonly XColor Green = XColor.FromArgb(22, 163, 74);
    private static readonly XColor GreenDark = XColor.FromArgb(21, 128, 61);
    private static readonly XColor GreenSoft = XColor.FromArgb(240, 253, 244);

    private const string Sans = "Arial";
    private const string Mono = "Courier New";

    public static byte[] Build(LicenseCertificateModel m, byte[]? logoPng)
    {
        try { GlobalFontSettings.UseWindowsFontsUnderWindows = true; } catch { /* resolver already set */ }

        using var doc = new PdfDocument();
        doc.Info.Title = $"EZOFIS License Certificate {m.CertificateNo}";
        doc.Info.Author = "EZOFIS";
        doc.Info.Subject = $"License certificate for {m.LicensedTo}";
        var page = doc.AddPage();
        page.Size = PdfSharp.PageSize.A4;
        using var g = XGraphics.FromPdfPage(page);
        double W = page.Width.Point, H = page.Height.Point;
        const double L = 48;
        double R = W - 48, CW = R - L;

        // ── letterhead ──
        g.DrawRectangle(new XSolidBrush(Brand), 0, 0, W, 6);
        double y = 34;
        if (logoPng != null)
        {
            using var ms = new MemoryStream(logoPng);
            var img = XImage.FromStream(ms);
            const double lw = 118;
            g.DrawImage(img, L, y, lw, lw * img.PixelHeight / img.PixelWidth);
        }
        else Text(g, "ezofis", F(20, XFontStyleEx.Bold), Brand, L, y);
        TextRight(g, "LICENSE CERTIFICATE", F(17, XFontStyleEx.Bold), Ink, R, y);
        TextRight(g, $"Certificate No.  {m.CertificateNo}", F(9), Body, R, y + 24);
        TextRight(g, $"Issue date  {m.IssueDate}", F(9), Body, R, y + 37);
        VerifiedMark(g, R, y + 52);
        y += 78;
        g.DrawLine(new XPen(Line, 1), L, y, R, y);
        y += 18;

        // ── statement ──
        y = Paragraph(g, $"This certificate confirms that the licensee named below is entitled to use EZOFIS as set out in this " +
                         $"document, from the start of the term until its end date.", F(10), Body, L, y, CW, 14);
        y += 14;

        // ── licensee ──
        y = Section(g, "Licensee", L, y, R);
        var licensee = new List<(string, string)>
        {
            ("Licensed to", m.LicensedTo),
            ("Legal entity", m.LegalEntity),
            ("Customer ID", m.CustomerId),
            ("Deployment", m.Deployment),
            ("Deployment ID", m.DeploymentId),
        };
        if (!string.IsNullOrWhiteSpace(m.AdminContact)) licensee.Add(("Administrator", m.AdminContact!));
        y = KeyValues(g, licensee, L, y, CW);
        y += 14;

        // ── entitlement table ──
        y = Section(g, "Entitlement", L, y, R);
        var cols = new[] { ("Product / item", 0.27), ("Edition", 0.14), ("Metric", 0.18), ("Quantity", 0.14), ("Term", 0.27) };
        double rowH = 22, x;
        g.DrawRectangle(new XSolidBrush(HeadFill), L, y, CW, rowH);
        x = L;
        foreach (var (name, share) in cols)
        {
            Text(g, name.ToUpperInvariant(), F(7.5, XFontStyleEx.Bold), BrandDark, x + 8, y + 7.5);
            x += CW * share;
        }
        y += rowH;
        for (var i = 0; i < m.Entitlements.Count; i++)
        {
            var e = m.Entitlements[i];
            if (i % 2 == 1) g.DrawRectangle(new XSolidBrush(Zebra), L, y, CW, rowH);
            var cells = new[] { e.Item, e.Edition, e.Metric, e.Quantity, e.Term };
            x = L;
            for (var c = 0; c < cols.Length; c++)
            {
                var w = CW * cols[c].Item2 - 14;
                Text(g, cells[c], Fit(g, cells[c], 9.5, w, c == 0 ? XFontStyleEx.Bold : XFontStyleEx.Regular), Ink, x + 8, y + 6.5);
                x += CW * cols[c].Item2;
            }
            y += rowH;
            g.DrawLine(new XPen(Line, 0.75), L, y, R, y);
        }
        g.DrawRectangle(new XPen(Line, 0.75), L, y - rowH * (m.Entitlements.Count + 1), CW, rowH * (m.Entitlements.Count + 1));
        y += 8;
        y = Paragraph(g, $"Included features: {m.Features}", F(9), Body, L, y, CW, 13);
        y += 14;

        // ── license key ──
        y = Section(g, "License key", L, y, R);
        var keyRows = new List<(string, string)> { ("License type", m.KeyType), ("Key ID", m.CertificateNo) };
        if (m.ApplyBy != null) keyRows.Add(("Apply by", m.ApplyBy));
        if (!string.IsNullOrWhiteSpace(m.OrderRef)) keyRows.Add(("Order reference", m.OrderRef!));
        y = KeyValues(g, keyRows, L, y, CW);
        y += 4;
        Text(g, "Activation code", F(8.5), Quiet, L, y + 9);
        var box = new XRect(L + 120, y, 260, 26);
        g.DrawRectangle(new XPen(Line, 0.75), new XSolidBrush(Zebra), box);
        g.DrawString(m.ActivationCode, new XFont(Mono, 12, XFontStyleEx.Bold), new XSolidBrush(Ink), box, XStringFormats.Center);
        y += 36;
        y = Paragraph(g, "Apply it in EZOFIS under Settings → License & Subscription → Apply license key. On-premise installations " +
                         "upload the signed .lic file sent with this certificate.", F(8.5), Quiet, L, y, CW, 12);
        y += 14;

        // ── terms ──
        y = Section(g, "Terms of use", L, y, R);
        y = Paragraph(g, "This license is granted to the licensee named above under the agreement between EZOFIS and the licensee, " +
                         "for the deployment and quantities shown. It may not be transferred, resold or used for another deployment " +
                         "without written consent from EZOFIS. The signed license key is the controlling record; this certificate " +
                         "is a summary of it and is valid only with the matching key. Keep the activation code confidential.",
            F(8.5), Body, L, y, CW, 12);
        y += 18;

        // ── issuer and signature ──
        y = Section(g, "Issued by", L, y, R);
        double half = CW / 2;
        var top = y;
        Text(g, "EZOFIS License Authority", F(10.5, XFontStyleEx.Bold), Ink, L, y);
        y += 15;
        Text(g, $"Issued by {m.IssuedBy}", F(9), Body, L, y);
        y += 13;
        if (m.ApprovedBy != null) { Text(g, $"Approved by {m.ApprovedBy}", F(9), Body, L, y); y += 13; }
        Text(g, $"Issue date {m.IssueDate}", F(9), Body, L, y);

        double sx = L + half + 10, sy = top;
        g.DrawRectangle(new XPen(Green, 0.9), new XSolidBrush(GreenSoft), sx, sy - 4, half - 10, 74);
        TickBadge(g, sx + 17, sy + 9, 8);
        Text(g, "DIGITALLY SIGNED BY EZOFIS", F(8.5, XFontStyleEx.Bold), GreenDark, sx + 30, sy + 4);
        Text(g, "Algorithm  Ed25519 (EdDSA)", F(8.5), Body, sx + 10, sy + 19);
        Text(g, $"Signing key  {m.SigningKey}", F(8.5), Body, sx + 10, sy + 31);
        Text(g, "Fingerprint", F(8.5), Body, sx + 10, sy + 43);
        Text(g, m.Fingerprint, new XFont(Mono, 8), Ink, sx + 10, sy + 55);

        // ── footer ──
        g.DrawLine(new XPen(Line, 0.75), L, H - 46, R, H - 46);
        Text(g, "EZOFIS · AI Workflow Automation", F(7.5), Quiet, L, H - 38);
        TextRight(g, $"Certificate {m.CertificateNo} · Page 1 of 1", F(7.5), Quiet, R, H - 38);
        Text(g, "The fingerprint is SHA-256 of the signed key in the .lic file; it matches this certificate to that key.", F(7), Quiet, L, H - 27);

        using var outStream = new MemoryStream();
        doc.Save(outStream, false);
        return outStream.ToArray();
    }

    private static XFont F(double size, XFontStyleEx style = XFontStyleEx.Regular) => new(Sans, size, style);

    /// <summary>A green filled circle with a white tick: the EZOFIS "verified original" mark.</summary>
    private static void TickBadge(XGraphics g, double cx, double cy, double r)
    {
        g.DrawEllipse(new XSolidBrush(Green), cx - r, cy - r, 2 * r, 2 * r);
        var pen = new XPen(XColor.FromArgb(255, 255, 255), r * 0.28) { LineCap = XLineCap.Round, LineJoin = XLineJoin.Round };
        g.DrawLines(pen, new[]
        {
            new XPoint(cx - r * 0.45, cy + r * 0.02),
            new XPoint(cx - r * 0.12, cy + r * 0.36),
            new XPoint(cx + r * 0.48, cy - r * 0.32),
        });
    }

    /// <summary>Right-aligned green pill under the certificate number: tick + "Original · Verified by EZOFIS".</summary>
    private static void VerifiedMark(XGraphics g, double right, double y)
    {
        const string label = "Original  ·  Verified by EZOFIS";
        var f = F(8.5, XFontStyleEx.Bold);
        var w = g.MeasureString(label, f).Width + 34;
        var rect = new XRect(right - w, y, w, 20);
        g.DrawRoundedRectangle(new XPen(Green, 0.9), new XSolidBrush(GreenSoft), rect, new XSize(10, 10));
        TickBadge(g, rect.X + 12, rect.Y + 10, 6.5);
        g.DrawString(label, f, new XSolidBrush(GreenDark), new XRect(rect.X + 23, rect.Y + 4.5, w, 12), XStringFormats.TopLeft);
    }

    private static void Text(XGraphics g, string s, XFont f, XColor c, double x, double y) =>
        g.DrawString(s, f, new XSolidBrush(c), new XRect(x, y, 1000, f.Size + 4), XStringFormats.TopLeft);

    private static void TextRight(XGraphics g, string s, XFont f, XColor c, double right, double y) =>
        g.DrawString(s, f, new XSolidBrush(c), new XRect(right - 1000, y, 1000, f.Size + 4), XStringFormats.TopRight);

    /// <summary>A section title with a rule under it; returns the y below.</summary>
    private static double Section(XGraphics g, string title, double l, double y, double r)
    {
        Text(g, title.ToUpperInvariant(), F(9, XFontStyleEx.Bold), BrandDark, l, y);
        g.DrawLine(new XPen(Brand, 1), l, y + 15, l + 28, y + 15);
        return y + 24;
    }

    /// <summary>Label / value rows in a fixed label column; returns the y below.</summary>
    private static double KeyValues(XGraphics g, IReadOnlyList<(string Label, string Value)> rows, double l, double y, double width)
    {
        const double labelW = 120;
        foreach (var (label, value) in rows)
        {
            Text(g, label, F(9), Quiet, l, y);
            Text(g, value, Fit(g, value, 9.5, width - labelW, XFontStyleEx.Bold), Ink, l + labelW, y);
            y += 15;
        }
        return y;
    }

    /// <summary>Word-wrapped text; returns the y below the last line.</summary>
    private static double Paragraph(XGraphics g, string text, XFont f, XColor c, double l, double y, double width, double lineH)
    {
        var line = "";
        foreach (var word in text.Split(' '))
        {
            var next = line.Length == 0 ? word : line + " " + word;
            if (line.Length > 0 && g.MeasureString(next, f).Width > width)
            {
                Text(g, line, f, c, l, y);
                y += lineH;
                line = word;
            }
            else line = next;
        }
        if (line.Length > 0) { Text(g, line, f, c, l, y); y += lineH; }
        return y;
    }

    /// <summary>Shrinks the font until <paramref name="text"/> fits <paramref name="width"/>.</summary>
    private static XFont Fit(XGraphics g, string text, double size, double width, XFontStyleEx style = XFontStyleEx.Regular)
    {
        var f = F(size, style);
        while (size > 6.5 && g.MeasureString(text, f).Width > width)
        {
            size -= 0.5;
            f = F(size, style);
        }
        return f;
    }
}

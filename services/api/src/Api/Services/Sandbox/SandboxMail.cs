using System.Net;
using SaaSApp.Catalog;

namespace SaaSApp.Api.Services.Sandbox;

/// <summary>
/// Sandbox and trial mails in the EZOFIS mail layout (as the login code and license mails): white page, the black EZOFIS
/// logo, a centred heading, one bordered box with the text, a black button and "Thanks, The Ezofis Team", and a grey note.
/// </summary>
public static class SandboxMail
{
    private static readonly string LogoImg =
        $"""<img src="{EzofisOtpMail.LogoUrl}" alt="Ezofis" width="160" style="display:block;border:0;outline:none;text-decoration:none;height:auto;margin:0 auto 28px;" />""";

    private const string Text = "font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;font-weight:400;color:#1f2328;text-align:left;";

    public static string H(string? v) => WebUtility.HtmlEncode(v ?? "");

    /// <summary>One paragraph inside the box (already-safe HTML).</summary>
    public static string P(string html) => $"""<p style="margin:0 0 12px;{Text}">{html}</p>""";

    /// <summary>A black button, as in the login and license mails.</summary>
    public static string Button(string url, string label) =>
        $"""<a href="{H(url)}" style="display:inline-block;background:#1f2328;color:#ffffff;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;padding:10px 20px;border-radius:6px">{H(label)}</a>""";

    /// <param name="headingHtml">Centred heading (already-safe HTML).</param>
    /// <param name="bodyHtml">Paragraphs for the box (already-safe HTML).</param>
    /// <param name="footer">Grey note under the box (plain text).</param>
    public static string Layout(string headingHtml, string bodyHtml, string buttonUrl, string buttonLabel, string footer) => $"""
        <!DOCTYPE html>
        <html>
        <body style="margin:0;padding:0;background:#ffffff;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
            <tr>
              <td align="center" style="padding:48px 16px 32px;">
                {LogoImg}
                <p style="margin:0 0 28px;font-family:Arial,Helvetica,sans-serif;font-size:22px;line-height:1.35;font-weight:400;color:#1f2328;">{headingHtml}</p>
                <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;border:1px solid #d0d7de;border-radius:6px;">
                  <tr><td style="padding:22px 24px 4px;">{bodyHtml}</td></tr>
                  <tr><td style="padding:8px 24px 4px;text-align:left;">{Button(buttonUrl, buttonLabel)}</td></tr>
                  <tr><td style="padding:16px 24px 22px;{Text}">Thanks,<br/>The Ezofis Team</td></tr>
                </table>
                <p style="margin:28px 0 0;max-width:520px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;font-weight:400;color:#656d76;">{H(footer)}</p>
              </td>
            </tr>
          </table>
        </body>
        </html>
        """;
}

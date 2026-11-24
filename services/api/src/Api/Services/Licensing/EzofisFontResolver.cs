using PdfSharp.Fonts;

namespace SaaSApp.Api.Services.Licensing;

/// <summary>
/// PDFsharp font resolver for PDFs the API draws itself. Serves the bundled DejaVu fonts (Assets/Fonts, free to
/// redistribute: see LICENSE_DEJAVU.txt), so the License Certificate renders the same on Windows and on a Linux host
/// that has no Arial or Courier New. Every other family goes to PDFsharp's platform resolver, as before (report PDFs
/// keep using Windows fonts under Windows). Install once at start-up with <see cref="Install"/>.
/// </summary>
public sealed class EzofisFontResolver : IFontResolver
{
    public const string Sans = "DejaVu Sans";
    public const string Mono = "DejaVu Sans Mono";

    private static readonly Dictionary<string, string> Faces = new(StringComparer.Ordinal)
    {
        ["DejaVuSans"] = "DejaVuSans.ttf",
        ["DejaVuSans-Bold"] = "DejaVuSans-Bold.ttf",
        ["DejaVuSansMono"] = "DejaVuSansMono.ttf",
        ["DejaVuSansMono-Bold"] = "DejaVuSansMono-Bold.ttf",
    };

    private static readonly object Gate = new();
    private static bool _installed;

    /// <summary>Sets the resolver once; PDFsharp allows it only before the first font is used.</summary>
    public static void Install()
    {
        lock (Gate)
        {
            if (_installed) return;
            _installed = true;
            try
            {
                GlobalFontSettings.UseWindowsFontsUnderWindows = true;
                GlobalFontSettings.FontResolver = new EzofisFontResolver();
            }
            catch (InvalidOperationException)
            {
                // A font was already used (or a resolver set) in this process; keep what is there.
            }
        }
    }

    public FontResolverInfo? ResolveTypeface(string familyName, bool isBold, bool isItalic)
    {
        var face = familyName switch
        {
            Sans => isBold ? "DejaVuSans-Bold" : "DejaVuSans",
            Mono => isBold ? "DejaVuSansMono-Bold" : "DejaVuSansMono",
            _ => null,
        };
        if (face != null)
            // DejaVu here has no italic face: PDFsharp simulates italic when asked.
            return new FontResolverInfo(face, false, isItalic);
        return PlatformFontResolver.ResolveTypeface(familyName, isBold, isItalic);
    }

    public byte[]? GetFont(string faceName)
    {
        if (!Faces.TryGetValue(faceName, out var file)) return null;
        using var stream = typeof(EzofisFontResolver).Assembly.GetManifestResourceStream("fonts." + file);
        if (stream == null) return null;
        using var ms = new MemoryStream();
        stream.CopyTo(ms);
        return ms.ToArray();
    }
}

using System.Text;
using PdfSharp.Pdf;
using SaaSApp.Repository.Infrastructure.Services;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;

namespace SaaSApp.Api.Tests;

public class PdfSignatureStampTests
{
    [Fact]
    public void Stamp_keeps_the_signature_background_transparent()
    {
        using var pdf = new MemoryStream();
        using (var document = new PdfDocument())
        {
            document.AddPage();
            document.Save(pdf, false);
        }
        pdf.Position = 0;

        // One inked pixel; the rest of the canvas is transparent, like a drawn signature.
        using var png = new MemoryStream();
        using (var image = new Image<Rgba32>(40, 20))
        {
            image[10, 10] = new Rgba32(26, 26, 26, 255);
            image.SaveAsPng(png);
        }

        var stamped = PdfSignatureStampService.StampSignature(pdf, 1, 50, 50, 120, 60, png.ToArray());

        // A soft mask is how a PDF stores an image's transparency.
        Assert.Contains("/SMask", Encoding.Latin1.GetString(stamped));
    }
}

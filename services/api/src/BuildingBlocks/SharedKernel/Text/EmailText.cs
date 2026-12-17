using System.Globalization;
using System.Text;

namespace SaaSApp.SharedKernel.Text;

/// <summary>
/// Cleans an email address or username typed or pasted by a person.
/// Text copied from Word, PDFs, chat apps and web pages often carries invisible format characters (word joiner U+2060,
/// zero-width space U+200B, byte order mark U+FEFF, direction marks, soft hyphen). <c>string.Trim()</c> does not remove
/// them, so the saved value then never equals the same address typed by hand and sign-in finds no account.
/// </summary>
public static class EmailText
{
    /// <summary>The value without invisible format characters and without surrounding white space. Never null.</summary>
    public static string Clean(string? value)
    {
        if (string.IsNullOrEmpty(value))
            return string.Empty;

        // Common case: nothing to remove, keep the same string (no allocation).
        var hasInvisible = false;
        foreach (var rune in value.EnumerateRunes())
        {
            if (IsInvisible(rune))
            {
                hasInvisible = true;
                break;
            }
        }

        if (!hasInvisible)
            return value.Trim();

        var builder = new StringBuilder(value.Length);
        foreach (var rune in value.EnumerateRunes())
        {
            if (!IsInvisible(rune))
                builder.Append(rune.ToString());
        }

        return builder.ToString().Trim();
    }

    /// <summary>Like <see cref="Clean"/>, but null stays null (for optional fields).</summary>
    public static string? CleanOrNull(string? value) => value is null ? null : Clean(value);

    private static bool IsInvisible(Rune rune) =>
        Rune.GetUnicodeCategory(rune) == UnicodeCategory.Format;
}

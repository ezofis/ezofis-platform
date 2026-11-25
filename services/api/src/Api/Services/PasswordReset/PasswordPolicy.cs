using System.Text.RegularExpressions;

namespace SaaSApp.Api.Services.PasswordReset;

/// <summary>
/// The rules a new password must meet. They match the checklist the web app shows on sign-up, so the
/// server no longer trusts the browser to enforce them.
/// </summary>
public static class PasswordPolicy
{
    public const int MinimumLength = 8;
    public const int MaximumLength = 128;

    public const string RulesMessage =
        "Use at least 8 characters with an uppercase letter, a lowercase letter, a number and a special character (!@#$%^&*).";

    private static readonly Regex Upper = new("[A-Z]", RegexOptions.Compiled);
    private static readonly Regex Lower = new("[a-z]", RegexOptions.Compiled);
    private static readonly Regex Digit = new(@"\d", RegexOptions.Compiled);
    private static readonly Regex Special = new(@"[!@#$%^&*]", RegexOptions.Compiled);

    /// <summary>Returns null when the password is acceptable, otherwise a message for the user.</summary>
    public static string? Validate(string? password)
    {
        if (string.IsNullOrEmpty(password))
            return "Enter a new password.";

        if (password.Length > MaximumLength)
            return $"Use at most {MaximumLength} characters.";

        if (password.Length < MinimumLength
            || !Upper.IsMatch(password)
            || !Lower.IsMatch(password)
            || !Digit.IsMatch(password)
            || !Special.IsMatch(password))
        {
            return RulesMessage;
        }

        return null;
    }
}

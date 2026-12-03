using SaaSApp.Users.Domain.Entities;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Api.Services;

/// <summary>Texts a 6-digit sign-in code with the same SMS sender (Twilio, <c>Sms:Twilio</c>) as the SLA notifications.</summary>
public interface ILoginSmsOtpService
{
    /// <summary>The user's number in international form, or null when the profile has none.</summary>
    string? PhoneOf(User user);

    /// <summary>Texts a new code and returns it. Throws <see cref="InvalidOperationException"/> with a message for the user when it cannot.</summary>
    Task<string> SendCodeAsync(User user, string purpose, CancellationToken cancellationToken = default);
}

public sealed class LoginSmsOtpService : ILoginSmsOtpService
{
    private readonly ISmsSender _sms;
    private readonly ILogger<LoginSmsOtpService> _logger;

    public LoginSmsOtpService(ISmsSender sms, ILogger<LoginSmsOtpService> logger)
    {
        _sms = sms;
        _logger = logger;
    }

    public string? PhoneOf(User user) => WorkflowSlaNotifier.ComposePhone(user.PhoneNo, user.CountryCode);

    public async Task<string> SendCodeAsync(User user, string purpose, CancellationToken cancellationToken = default)
    {
        var phone = PhoneOf(user)
            ?? throw new InvalidOperationException("There's no mobile number on your account. Ask your administrator to add one in User Management.");
        if (!_sms.IsConfigured)
            throw new InvalidOperationException("Text messages aren't set up for this organization yet.");

        var code = System.Security.Cryptography.RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6");
        // Same style as the SLA texts ("EZOFIS SLA: ..."): product name, what it is for, then the detail.
        var text = $"EZOFIS {purpose}: your code is {code}. It expires in 10 minutes. Don't share it with anyone.";
        if (!await _sms.SendAsync(phone, text, cancellationToken))
        {
            _logger.LogWarning("Sign-in code SMS was not sent for user {UserId}", user.Id);
            throw new InvalidOperationException("We couldn't send the text message. Try again later.");
        }

        return code;
    }

    /// <summary>"•••• 7876": enough for the user to recognise the number.</summary>
    public static string Mask(string phone)
    {
        var digits = new string(phone.Where(char.IsDigit).ToArray());
        return digits.Length <= 4 ? phone : $"•••• {digits[^4..]}";
    }
}

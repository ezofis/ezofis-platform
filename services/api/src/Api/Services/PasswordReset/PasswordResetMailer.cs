using System.Net;
using System.Net.Mail;
using Microsoft.EntityFrameworkCore;
using SaaSApp.Catalog;
using SaaSApp.Catalog.Entities;
using SaaSApp.Catalog.Persistence;

namespace SaaSApp.Api.Services.PasswordReset;

/// <summary>Sends the reset code with the catalog mail settings, the same path as the sign-up and login codes.</summary>
public sealed class PasswordResetMailer : IPasswordResetMailer
{
    public const string Subject = "[Ezofis] Your Password Reset Code";

    private readonly IDbContextFactory<CatalogDbContext> _catalogFactory;

    public PasswordResetMailer(IDbContextFactory<CatalogDbContext> catalogFactory)
    {
        _catalogFactory = catalogFactory;
    }

    public async Task SendCodeAsync(string email, string code, CancellationToken cancellationToken)
    {
        MailSetting settings;
        await using (var catalog = await _catalogFactory.CreateDbContextAsync(cancellationToken))
        {
            settings = await catalog.MailSettings
                .AsNoTracking()
                .Where(x => x.Preference == 1 && !x.Isdeleted)
                .OrderByDescending(x => x.SettingId)
                .FirstOrDefaultAsync(cancellationToken)
                ?? throw new InvalidOperationException("Mail settings are not configured for the reset code email.");
        }

        if (string.IsNullOrWhiteSpace(settings.EmailId)
            || string.IsNullOrWhiteSpace(settings.Password)
            || string.IsNullOrWhiteSpace(settings.OutgoingServer)
            || settings.OutgoingPort <= 0)
        {
            throw new InvalidOperationException("Mail settings have an invalid SMTP configuration.");
        }

        using var mail = new MailMessage
        {
            From = EzofisMailAddress.System(settings.EmailId),
            Subject = Subject,
        };
        mail.To.Add(email);
        EzofisOtpMail.Apply(
            mail,
            FirstNameFromEmail(email),
            code,
            "Use this code to reset your Ezofis password. If you did not ask for it, you can ignore this email:",
            $"{(int)PasswordResetService.CodeLifetime.TotalMinutes} minutes");

        using var smtp = new SmtpClient(settings.OutgoingServer, settings.OutgoingPort)
        {
            Credentials = new NetworkCredential(settings.EmailId, settings.Password),
            EnableSsl = true,
        };

        await smtp.SendMailAsync(mail, cancellationToken);
    }

    private static string FirstNameFromEmail(string email)
    {
        var part = email.Split('@')[0].Split('.', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
        return string.IsNullOrWhiteSpace(part) ? "User" : char.ToUpperInvariant(part[0]) + part[1..].ToLowerInvariant();
    }
}

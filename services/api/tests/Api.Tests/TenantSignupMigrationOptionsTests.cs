using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using SaaSApp.Api.Services;

namespace SaaSApp.Api.Tests;

public class TenantSignupMigrationOptionsTests
{
    [Fact]
    public void NewTenantMigration_IgnoresPendingModelChanges_BecauseTheSeedModelIsNeverIdenticalTwice()
    {
        // The Users seed data uses DateTime.UtcNow in an entity constructor, so EF Core 9+ saw "pending model changes" on every
        // build and Migrate threw, which made signup of a new tenant fail after the .NET 10 upgrade.
        var options = TenantSignupService.CreateUsersMigrationOptions("Host=localhost;Database=x;Username=u;Password=p");

        var core = options.FindExtension<CoreOptionsExtension>();
        Assert.NotNull(core);
        Assert.Equal(WarningBehavior.Ignore, core!.WarningsConfiguration.GetBehavior(RelationalEventId.PendingModelChangesWarning));
    }

    [Fact]
    public void OtherWarnings_AreNotSwallowed()
    {
        var options = TenantSignupService.CreateUsersMigrationOptions("Host=localhost;Database=x;Username=u;Password=p");

        var core = options.FindExtension<CoreOptionsExtension>()!;
        Assert.NotEqual(WarningBehavior.Ignore, core.WarningsConfiguration.GetBehavior(RelationalEventId.MigrationsUserTransactionWarning));
    }
}

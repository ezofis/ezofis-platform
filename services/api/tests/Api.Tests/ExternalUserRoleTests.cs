using SaaSApp.Users.Domain.Entities;
using Xunit;

namespace Api.Tests;

public sealed class ExternalUserRoleTests
{
    [Theory]
    [InlineData("Admin", true)]
    [InlineData("Business User", true)]
    [InlineData("TenantUser", true)]
    [InlineData("ExternalUser", false)]
    [InlineData("Estimator", false)]
    public void Only_admin_and_business_user_are_default(string name, bool expected) =>
        Assert.Equal(expected, Role.IsDefaultName(name));

    [Fact]
    public void Outside_people_are_known_by_the_user_role_and_get_folder_only()
    {
        Assert.True(User.IsExternalUserRole(" externaluser "));
        Assert.False(User.IsExternalUserRole("Business User"));
        Assert.Equal(["folder"], User.ExternalUserPermissionKeys);
        Assert.True(Role.IsReservedName("ExternalUser"));
    }
}

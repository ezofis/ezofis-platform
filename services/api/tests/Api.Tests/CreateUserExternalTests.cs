using System.Reflection;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Application.Users.Commands.CreateUser;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Api.Tests;

/// <summary>Adding a user who was only a share guest makes them a member instead of reporting a duplicate.</summary>
public class CreateUserExternalTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");

    [Fact]
    public async Task AGuest_BecomesAnInternalUser_WithTheChosenRole()
    {
        var guest = User.Create(Tenant, "guest@example.com", "guest", User.RoleExternalUser, userType: "External");

        var result = await Handler(guest).Handle(Command(), CancellationToken.None);

        Assert.True(result.Success, result.Error);
        Assert.Equal(guest.Id, result.UserId);
        Assert.Equal(User.RoleBusinessUser, guest.Role);
        Assert.Equal("Internal", guest.UserType);
        Assert.Equal("New Member", guest.DisplayName);
    }

    [Fact]
    public async Task AMember_IsStillADuplicate()
    {
        var member = User.Create(Tenant, "guest@example.com", "Member", User.RoleBusinessUser);

        var result = await Handler(member).Handle(Command(), CancellationToken.None);

        Assert.False(result.Success);
        Assert.Equal("A user with this email already exists.", result.Error);
    }

    private static CreateUserCommand Command() => new(
        "guest@example.com", "New Member", null, User.RoleBusinessUser, null, null, null, null, "GoogleSSO",
        null, null, "No", null, null, null, null, null, null, null, "No", null, null, null, null, null,
        null, null, null, null, null, null);

    private static CreateUserCommandHandler Handler(User existing) =>
        new(
            Stub<IUserRepository>(
                (nameof(IUserRepository.GetByEmailAsync), Task.FromResult<User?>(existing)),
                (nameof(IUserRepository.Update), null)),
            Stub<IGroupRepository>(),
            Stub<IUsersSchemaEnsurer>(),
            Stub<IBuiltinRoleProvisioning>(
                (nameof(IBuiltinRoleProvisioning.SyncUserMembershipAsync), Task.CompletedTask)),
            Stub<ITenantContext>(("get_TenantId", (Guid?)Tenant)));

    private static T Stub<T>(params (string Method, object? Result)[] replies) where T : class
    {
        var proxy = DispatchProxy.Create<T, Replies>();
        ((Replies)(object)proxy).Map = replies.ToDictionary(r => r.Method, r => r.Result);
        return proxy;
    }

    public class Replies : DispatchProxy
    {
        internal Dictionary<string, object?> Map { get; set; } = [];

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            Map.TryGetValue(targetMethod!.Name, out var reply)
                ? reply
                : throw new InvalidOperationException($"{targetMethod.Name} was not expected.");
    }
}

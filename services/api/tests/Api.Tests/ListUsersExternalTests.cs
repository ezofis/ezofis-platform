using System.Reflection;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Application.Users.Queries.ListUsers;
using SaaSApp.Users.Domain.Entities;

namespace SaaSApp.Api.Tests;

/// <summary>The Manage Users list shows the workspace's members, not its share / portal guests.</summary>
public class ListUsersExternalTests
{
    private static readonly Guid Tenant = Guid.Parse("11111111-1111-1111-1111-111111111111");

    [Fact]
    public async Task ExternalUsers_AreLeftOutOfTheUserList()
    {
        var admin = User.Create(Tenant, "admin@example.com", "Admin", User.RoleAdmin);
        var member = User.Create(Tenant, "member@example.com", "Member", User.RoleTenantUser);
        var guest = User.Create(Tenant, "guest@example.com", "Guest", User.RoleExternalUser);

        var result = await Handler(admin, member, guest).Handle(new ListUsersQuery(), CancellationToken.None);

        Assert.Equal(
            ["admin@example.com", "member@example.com"],
            result.Items.Select(u => u.Email).OrderBy(e => e).ToArray());
    }

    [Fact]
    public async Task TheExternalUserRole_IsMatchedWithoutCaseOrSpaces()
    {
        var guest = User.Create(Tenant, "guest@example.com", "Guest", " externaluser ");

        var result = await Handler(guest).Handle(new ListUsersQuery(), CancellationToken.None);

        Assert.Empty(result.Items);
    }

    private static ListUsersQueryHandler Handler(params User[] users) =>
        new(Stub<IUserRepository>(
            (nameof(IUserRepository.ListAsync), Task.FromResult<IReadOnlyList<User>>(users)),
            (nameof(IUserRepository.GetByIdsAsync), Task.FromResult<IReadOnlyList<User>>([]))));

    private static T Stub<T>(params (string Method, object Result)[] replies) where T : class
    {
        var proxy = DispatchProxy.Create<T, Replies>();
        ((Replies)(object)proxy).Map = replies.ToDictionary(r => r.Method, r => r.Result);
        return proxy;
    }

    public class Replies : DispatchProxy
    {
        internal Dictionary<string, object> Map { get; set; } = [];

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            Map.TryGetValue(targetMethod!.Name, out var reply)
                ? reply
                : throw new InvalidOperationException($"{targetMethod.Name} was not expected.");
    }
}

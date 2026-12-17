using MediatR;
using SaaSApp.Users.Application.Contracts;
using SaaSApp.Users.Application.Users;

namespace SaaSApp.Users.Application.Users.Queries.ListUsers;

public sealed class ListUsersQueryHandler : IRequestHandler<ListUsersQuery, ListUsersQueryResult>
{
    private readonly IUserRepository _userRepository;

    public ListUsersQueryHandler(IUserRepository userRepository)
    {
        _userRepository = userRepository;
    }

    public async Task<ListUsersQueryResult> Handle(ListUsersQuery request, CancellationToken cancellationToken)
    {
        // External users (share, sign-request and portal guests) only reach what was shared with them: they are not
        // members to manage, so the Manage Users list leaves them out.
        var users = (await _userRepository.ListAsync(cancellationToken))
            .Where(u => !string.Equals(u.Role?.Trim(), Domain.Entities.User.RoleExternalUser, StringComparison.OrdinalIgnoreCase))
            .ToList();

        var managerIds = users
            .Where(u => u.ManagerId != null)
            .Select(u => u.ManagerId!.Value)
            .Distinct()
            .ToList();

        var managers = await _userRepository.GetByIdsAsync(managerIds, cancellationToken);
        var managerEmails = managers.ToDictionary(m => m.Id, m => m.Email);

        var items = users
            .Select(u =>
            {
                string? managerEmail = null;
                if (u.ManagerId != null && managerEmails.TryGetValue(u.ManagerId.Value, out var email))
                    managerEmail = email;

                return UserExtendedResponseMapper.Map(u, managerEmail);
            })
            .ToList();

        return new ListUsersQueryResult(items);
    }
}

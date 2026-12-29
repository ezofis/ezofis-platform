using MediatR;
using SaaSApp.Users.Application.Contracts;

namespace SaaSApp.Users.Application.Roles.Queries.ListRoles;

/// <param name="HiddenEmail">An account the user lists leave out; it is left out of the counts too.</param>
public record ListRolesQuery(string? HiddenEmail = null) : IRequest<ListRolesQueryResult>;

public record ListRolesQueryResult(IReadOnlyList<RoleListItem> Roles);

public sealed class ListRolesQueryHandler : IRequestHandler<ListRolesQuery, ListRolesQueryResult>
{
    private readonly IRoleRepository _roleRepository;

    public ListRolesQueryHandler(IRoleRepository roleRepository)
    {
        _roleRepository = roleRepository;
    }

    public async Task<ListRolesQueryResult> Handle(ListRolesQuery request, CancellationToken cancellationToken)
    {
        var roles = await _roleRepository.ListAsync(request.HiddenEmail, cancellationToken);
        return new ListRolesQueryResult(roles);
    }
}

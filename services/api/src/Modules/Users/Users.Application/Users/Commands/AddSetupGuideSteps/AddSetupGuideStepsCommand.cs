using MediatR;

namespace SaaSApp.Users.Application.Users.Commands.AddSetupGuideSteps;

/// <summary>Saves setup guide steps the user has finished. Steps already saved are kept.</summary>
public sealed record AddSetupGuideStepsCommand(Guid UserId, IReadOnlyList<string> Steps)
    : IRequest<AddSetupGuideStepsCommandResult>;

public sealed record AddSetupGuideStepsCommandResult(
    bool Found,
    IReadOnlyList<string> Steps,
    string? Error = null);

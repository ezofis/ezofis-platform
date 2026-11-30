using System.Text.RegularExpressions;
using MediatR;
using SaaSApp.Users.Application.Contracts;

namespace SaaSApp.Users.Application.Users.Commands.AddSetupGuideSteps;

public sealed partial class AddSetupGuideStepsCommandHandler
    : IRequestHandler<AddSetupGuideStepsCommand, AddSetupGuideStepsCommandResult>
{
    /// <summary>Most steps one call may send. The guide has only a handful.</summary>
    private const int MaxSteps = 20;

    private readonly IUserRepository _userRepository;

    public AddSetupGuideStepsCommandHandler(IUserRepository userRepository) =>
        _userRepository = userRepository;

    public async Task<AddSetupGuideStepsCommandResult> Handle(
        AddSetupGuideStepsCommand request,
        CancellationToken cancellationToken)
    {
        var steps = request.Steps ?? [];
        if (steps.Count == 0 || steps.Count > MaxSteps || steps.Any(s => s == null || !StepId().IsMatch(s)))
        {
            return new AddSetupGuideStepsCommandResult(
                Found: false,
                Steps: [],
                Error: $"Send 1 to {MaxSteps} step ids made of lowercase letters, digits and '-'.");
        }

        var user = await _userRepository.GetByIdAsync(request.UserId, cancellationToken);
        if (user == null)
            return new AddSetupGuideStepsCommandResult(Found: false, Steps: []);

        if (user.AddSetupGuideSteps(steps))
            _userRepository.Update(user);

        return new AddSetupGuideStepsCommandResult(Found: true, Steps: user.GetSetupGuideSteps());
    }

    [GeneratedRegex("^[a-z0-9-]{1,40}$")]
    private static partial Regex StepId();
}

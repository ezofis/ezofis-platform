using System.Reflection;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using SaaSApp.Api.AgentBuilder;
using SaaSApp.Api.Services;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Infrastructure.Jobs;

namespace SaaSApp.Api.Tests;

/// <summary>
/// P2-I: the four package registrations (<c>AddAgentBuilder</c>) fit together. Services that other modules register in Program.cs
/// (tenant context, repositories, MediatR ...) are replaced by do-nothing proxies, then every Agent Builder service must resolve with
/// scope validation on: no missing registration, no captive scoped dependency, and every contract interface has an implementation.
/// </summary>
public class AgentBuilderRegistrationTests
{
    public class Stub : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod is { ReturnType.IsValueType: true } && targetMethod.ReturnType != typeof(void) ? Activator.CreateInstance(targetMethod.ReturnType) : null;
    }

    private static readonly Regex Missing = new("Unable to resolve service for type '([^']+)'", RegexOptions.Compiled);

    private static ServiceProvider Build(out List<Type> stubbed)
    {
        stubbed = new List<Type>();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddAgentBuilder(new ConfigurationBuilder().Build());
        var create = typeof(DispatchProxy).GetMethods().Single(m => m.Name == nameof(DispatchProxy.Create) && m.GetGenericArguments().Length == 2);
        for (var i = 0; i < 60; i++)
        {
            try
            {
                return services.BuildServiceProvider(new ServiceProviderOptions { ValidateOnBuild = true, ValidateScopes = true });
            }
            catch (Exception ex)
            {
                var messages = ex is AggregateException agg ? agg.InnerExceptions.Select(e => e.Message) : new[] { ex.Message };
                var names = messages.SelectMany(m => Missing.Matches(m).Select(x => x.Groups[1].Value)).Distinct().ToList();
                var added = false;
                foreach (var name in names)
                {
                    var type = AppDomain.CurrentDomain.GetAssemblies().SelectMany(a => a.GetTypes().Where(t => t.FullName == name)).FirstOrDefault();
                    if (type is not { IsInterface: true } || stubbed.Contains(type))
                        continue;
                    services.AddScoped(type, _ => create.MakeGenericMethod(type, typeof(Stub)).Invoke(null, null)!);
                    stubbed.Add(type);
                    added = true;
                }
                if (!added)
                    throw;
            }
        }
        throw new InvalidOperationException("Could not stub the external services.");
    }

    [Fact]
    public void Every_agent_builder_service_resolves_and_only_foreign_interfaces_needed_stubs()
    {
        using var provider = Build(out var stubbed);
        // What had to be stubbed must be a service of another module (tenant, repositories ...), never one of the Agent Builder's own.
        Assert.DoesNotContain(stubbed, t => t.Name.StartsWith("IAgent", StringComparison.Ordinal));

        using var scope = provider.CreateScope();
        var sp = scope.ServiceProvider;
        foreach (var type in new[]
                 {
                     typeof(IAgentStepService), typeof(IAgentStepEnvironment), typeof(IAgentJobClient), typeof(IAgentRunClient), typeof(IAgentOutputMapper),
                     typeof(IAgentNumberSeries), typeof(IAgentTicketSummaryWriter), typeof(IAgentTicketSummaryReader), typeof(IAgentBuilderAuthorizer),
                     typeof(IAgentBuilderClient), typeof(RunAgentJob),
                 })
            Assert.NotNull(sp.GetRequiredService(type));
        Assert.Same(sp.GetRequiredService<IAgentTicketSummaryWriter>(), sp.GetRequiredService<IAgentTicketSummaryReader>());
    }
}

namespace SaaSApp.Workflow.Application.Contracts;

/// <summary>Current authenticated user context.</summary>
public interface ICurrentUserProvider
{
    /// <summary>Current user ID from JWT.</summary>
    Guid? GetUserId();

    /// <summary>True when the caller is the platform's own AI service (token carries <c>svc=agents</c>).</summary>
    bool IsServiceAgent => false;

    /// <summary>True when the caller is a tenant admin.</summary>
    bool IsAdmin => false;
}

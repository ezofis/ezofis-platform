namespace SaaSApp.Api.ErrorCapture;

/// <summary>Sends an error event somewhere. Must never block a request and never throw.</summary>
public interface IErrorReporter
{
    bool Enabled { get; }

    void Report(IReadOnlyDictionary<string, object?> properties);
}

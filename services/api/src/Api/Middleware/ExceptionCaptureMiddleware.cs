using System.Globalization;
using System.Security.Claims;
using SaaSApp.Catalog;
using Microsoft.AspNetCore.Routing;
using SaaSApp.Api.ErrorCapture;
using SaaSApp.Logging;

namespace SaaSApp.Api.Middleware;

/// <summary>
/// Catches unhandled exceptions, reports them to PostHog (no message text), and answers with a generic body
/// <c>{ "error": "Something went wrong", "code": "API-002", "correlationId": "..." }</c> instead of a bare 500.
/// Runs right after the correlation id middleware. Client disconnects and framework-level 4xx errors pass through untouched,
/// and existing 400 responses that controllers build themselves are not affected.
/// When the database server or a tenant pool is full (Postgres 53300 and similar), it answers 503 with <c>Retry-After</c>
/// and code <c>DB-001</c> instead, and reports the event as <c>DatabaseConnectionsFull</c> so error-watch routes it to DB-001.
/// </summary>
public sealed class ExceptionCaptureMiddleware
{
    public const string ErrorCode = "API-002";
    public const string DatabaseFullErrorCode = "DB-001";
    public const string DatabaseFullEventType = "DatabaseConnectionsFull";
    public const int DatabaseFullRetryAfterSeconds = 5;

    private readonly RequestDelegate _next;
    private readonly IErrorReporter _reporter;
    private readonly Microsoft.Extensions.Options.IOptions<ErrorCaptureOptions> _options;
    private readonly ILogger<ExceptionCaptureMiddleware> _logger;
    private readonly bool _passThroughDetails;

    public ExceptionCaptureMiddleware(
        RequestDelegate next,
        IErrorReporter reporter,
        Microsoft.Extensions.Options.IOptions<ErrorCaptureOptions> options,
        IConfiguration configuration,
        IHostEnvironment environment,
        ILogger<ExceptionCaptureMiddleware> logger)
    {
        _next = next;
        _reporter = reporter;
        _options = options;
        _logger = logger;
        // Developers who asked for detailed error pages still get them (the page is added outside this middleware).
        _passThroughDetails = configuration.GetValue<bool>("Diagnostics:ShowDetailedErrors") || environment.IsDevelopment();
    }

    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await _next(context);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            // The caller went away. Not an error.
            throw;
        }
        catch (BadHttpRequestException)
        {
            throw; // the framework turns these into a 4xx
        }
        catch (Exception ex)
        {
            var correlationId = context.Items[CorrelationIdMiddleware.CorrelationIdItemKey] as string ?? context.TraceIdentifier;
            var databaseFull = TransientConnectionErrors.IsTransient(ex);
            var status = databaseFull ? StatusCodes.Status503ServiceUnavailable : StatusCodes.Status500InternalServerError;
            Capture(context, ex, correlationId, status, databaseFull);

            if (context.Response.HasStarted || _passThroughDetails)
            {
                throw;
            }

            context.Response.Clear();
            context.Response.StatusCode = status;
            context.Response.Headers[CorrelationIdMiddleware.CorrelationIdHeaderName] = correlationId;
            if (databaseFull)
            {
                context.Response.Headers.RetryAfter = DatabaseFullRetryAfterSeconds.ToString(CultureInfo.InvariantCulture);
                await context.Response.WriteAsJsonAsync(new
                {
                    error = "The service is busy. Please try again in a few seconds.",
                    code = DatabaseFullErrorCode,
                    correlationId,
                });
                return;
            }

            await context.Response.WriteAsJsonAsync(new
            {
                error = "Something went wrong",
                code = ErrorCode,
                correlationId,
            });
        }
    }

    private void Capture(HttpContext context, Exception ex, string correlationId, int status, bool databaseFull)
    {
        try
        {
            var routeTemplate = (context.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText;
            var route = ErrorEventBuilder.RouteOf(routeTemplate, context.Request.Path.Value);
            // The full exception goes to the existing Serilog log (as unhandled errors already did). Only PostHog gets the message-free event.
            if (databaseFull)
            {
                _logger.LogWarning(ex, "Database connections full on {Method} {Route}, answered 503 (correlation {CorrelationId})",
                    context.Request.Method, route, correlationId);
            }
            else
            {
                _logger.LogError(ex, "Unhandled exception on {Method} {Route} (correlation {CorrelationId})",
                    context.Request.Method, route, correlationId);
            }

            if (!_reporter.Enabled)
            {
                return;
            }

            var tenant = context.User.FindFirst("tid")?.Value;
            var user = context.User.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? context.User.FindFirst("sub")?.Value;
            _reporter.Report(ErrorEventBuilder.Build(
                ex, routeTemplate, context.Request.Path.Value, context.Request.Method,
                status, correlationId, tenant, user, _options.Value,
                databaseFull ? DatabaseFullEventType : null));
        }
        catch (Exception captureFailure)
        {
            _logger.LogWarning("Error capture failed ({ExceptionType})", captureFailure.GetType().Name);
        }
    }
}

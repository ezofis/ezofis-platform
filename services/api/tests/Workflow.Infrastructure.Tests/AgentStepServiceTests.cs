using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using MsOptions = Microsoft.Extensions.Options.Options;
using SaaSApp.Workflow.Application.Contracts;
using SaaSApp.Workflow.Application.Workflows;
using SaaSApp.Workflow.Infrastructure.Options;
using SaaSApp.Workflow.Infrastructure.Services;
using static SaaSApp.Workflow.Infrastructure.Tests.AgentEngineTestSupport;

namespace SaaSApp.Workflow.Infrastructure.Tests;

/// <summary>P2-B pipeline: attempts, idempotency, duplicate-job guard, failure policies, comment, mapper, summary, rerun, inputs.</summary>
public sealed class AgentStepServiceTests
{
    private static readonly Guid Tenant = Guid.NewGuid(), User = Guid.NewGuid(), Wf = Guid.NewGuid(), Inst = Guid.NewGuid();

    private sealed class Rig
    {
        public FakeEnv Env = new();
        public FakeRuns Runs = null!;
        public FakeMapper? Mapper = new();
        public FakeSummary? Summary = new();
        public AgentStepService Service = null!;
        public StubProxy<IApAgentJobProgressService> Progress = StubProxy<IApAgentJobProgressService>.Create().Stub;
    }

    private static Rig Build(string activityId, AgentNodeSettings? node, params AgentRunEnvelope[] script) => Build(activityId, node, true, script);

    private static Rig Build(string activityId, AgentNodeSettings? node, bool seedPrep, params AgentRunEnvelope[] script)
    {
        var rig = new Rig { Runs = new FakeRuns(script) };
        if (seedPrep)
        {
            // the Qualify node reads the stored Document Preparation run of the ticket
            var prepRun = rig.Runs.Seed(Envelope("document-preparation.prepared"));
            rig.Summary!.Rows[(Inst, "act_prep")] = new AgentTicketSummaryRow(Inst, "act_prep", Wf, "Prep", "document-preparation", 1, Guid.Parse(prepRun), "succeeded", "READY", null, null, null, null, null, null, null, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddMinutes(-5));
        }

        rig.Env.Context = Context(activityId, node);
        // the stub proxy instance is needed as the interface; Create() returned both
        var (progress, stub) = StubProxy<IApAgentJobProgressService>.Create();
        rig.Progress = stub;
        rig.Service = new AgentStepService(
            rig.Env, rig.Runs, progress, MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 1, TransientWaitSeconds = 0 }), NullLogger<AgentStepService>.Instance,
            rig.Mapper, rig.Summary, rig.Summary);
        return rig;
    }

    private static AgentJobArgs Args(string activityId, int attempt = 1) => new(Tenant, User, Wf, Inst, activityId, "form-1", null, attempt);

    // ---- routes end to end through the service (fake runs)

    [Fact]
    public async Task An_invalid_select_value_sends_a_qualified_ticket_to_review_with_the_reason()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Mapper!.Warnings = new[] { new AgentMapWarning("project_type", AgentMapCodes.Tag(AgentMapCodes.InvalidOption, "'retrofit' is not an option")) };
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-opt");
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Contains("project_type", move.Comments);
    }

    [Fact]
    public async Task Other_mapper_warnings_do_not_change_the_route()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-w");
        Assert.Equal("Qualify", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public void A_timeout_is_never_retried_even_under_the_retry_policy()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Retry, RuleId = "r_needs_review", MaxAttempts = 3 } };
        Assert.False(AgentFailure.ShouldRetry(node, 1, 1, "timeout: the agent did not finish within 300 seconds."));
        Assert.True(AgentFailure.ShouldRetry(node, 1, 1, "model_error: 500"));
    }

    [Theory]
    [InlineData("ftl-qualify.qualify", "Qualify")]
    [InlineData("ftl-qualify.needs_review", "Needs review")]
    [InlineData("ftl-qualify.disqualify", "DisQualify")]
    public async Task Succeeded_outcomes_move_the_ticket_with_the_rule_label_the_comment_and_the_mapped_form(string envelope, string label)
    {
        var rig = Build("act_qualify", null, Envelope(envelope));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");

        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal(label, move.Review);
        Assert.Equal("act_qualify", move.ActivityId);
        Assert.Equal(Inst, move.WorkflowInstanceId);
        Assert.Equal(User, move.ActivityUserId);
        Assert.Equal(rig.Env.Author, move.CommentCreatedBy);
        Assert.Equal("AI Agent", move.CommentAuthorName);
        Assert.Null(move.TargetActivityId);
        Assert.StartsWith("AI Agent: ", move.Comments);
        Assert.Contains("Form notes:", move.Comments); // mapper warning is surfaced
        Assert.Equal("mapped", move.FormDataFields!["ctl_reasoning"]);
        Assert.Equal("[]", move.FormLineItemsJson);
        Assert.Single(rig.Mapper!.Built);
        Assert.False(rig.Mapper.Built[0].IsRerun);
    }

    [Fact]
    public async Task Review_status_routes_by_the_outcome_map_writes_no_form_and_lists_the_errors()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.review-after-repairs"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Contains("FTL-RULE-EXISTS", move.Comments);
        Assert.Empty(rig.Mapper!.Built);
        Assert.Null(move.FormDataFields);
        Assert.Equal(AgentRunStatuses.Review, Assert.Single(rig.Summary!.Upserts).Status); // the inbox still gets a row
    }

    [Fact]
    public async Task Failed_run_routes_to_review_by_policy_after_the_automatic_re_runs()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.failed")); // model_timeout, repeats
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Equal(3, rig.Runs.Starts.Count); // the first run and two automatic re-runs, then it stays failed
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Contains("could not finish", move.Comments);
        Assert.Contains("model_timeout", move.Comments);
        Assert.Contains("Sent to review", move.Comments);
        Assert.Contains("Run again automatically 2 times", move.Comments); // the ticket history says so
        Assert.Null(move.FormDataFields);
    }

    [Fact]
    public async Task A_temporary_failure_that_passes_on_the_second_run_moves_the_ticket_and_says_it_was_re_run()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.failed"), Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Equal(2, rig.Runs.Starts.Count);
        Assert.NotEqual(rig.Runs.Starts[0].IdempotencyKey, rig.Runs.Starts[1].IdempotencyKey); // a new run, not the stored failure
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Qualify", move.Review);
        Assert.Contains("Run again automatically 1 time", move.Comments);
    }

    [Fact]
    public async Task Automatic_re_runs_can_be_turned_off()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.failed"));
        var service = new AgentStepService(
            rig.Env, rig.Runs, StubProxy<IApAgentJobProgressService>.Create().Instance,
            MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 1, TransientRetryEnabled = false }), NullLogger<AgentStepService>.Instance,
            rig.Mapper, rig.Summary, rig.Summary);
        await service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Single(rig.Runs.Starts);
        Assert.DoesNotContain("automatically", Assert.Single(rig.Env.Moves).Comments);
    }

    [Fact]
    public async Task Needs_ocr_from_document_preparation_goes_to_the_review_rule()
    {
        var rig = Build("act_prep", null, Envelope("document-preparation.needs_ocr"));
        await rig.Service.ExecuteAsync(Args("act_prep"), "job-1");
        Assert.Equal("Needs review", Assert.Single(rig.Env.Moves).Review);
    }

    // ---- attempts and idempotency

    [Fact]
    public async Task Idempotency_key_is_instance_activity_attempt_and_the_correlation_id_is_the_job_id()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-77");
        var start = Assert.Single(rig.Runs.Starts);
        Assert.Equal($"{Inst:D}:act_qualify:1", start.IdempotencyKey);
        Assert.Equal("job-77", start.CorrelationId);
        Assert.Equal(1, start.Attempt);
        Assert.Equal(1, start.Version); // pinned node
        Assert.Equal("workflow", start.SourceKind);
        Assert.Equal("ftl-qualify", start.AgentSlug);
        Assert.Equal("error", start.ValidatorSeverity!["FTL-NEWCON"]);
    }

    [Fact]
    public async Task The_nodes_master_forms_go_to_the_run()
    {
        var node = Node("act_qualify") with { RecordSources = new Dictionary<string, string> { ["po_master"] = "85dc9cd7-63ef-4d19-a23e-b13159c87534" } };
        var rig = Build("act_qualify", node, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Equal("85dc9cd7-63ef-4d19-a23e-b13159c87534", Assert.Single(rig.Runs.Starts).RecordSources!["po_master"]);
    }

    [Fact]
    public async Task Latest_version_policy_sends_no_version()
    {
        var node = Node("act_qualify") with { VersionPolicy = AgentVersionPolicies.Latest, PinnedVersion = null };
        var rig = Build("act_qualify", node, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        Assert.Null(rig.Runs.Starts[0].Version);
    }

    [Fact]
    public async Task Abandoned_run_starts_attempt_plus_one_once_with_a_new_idempotency_key_and_then_routes_the_result()
    {
        var abandoned = Envelope("ftl-qualify.failed") with { Error = "abandoned: the agents service restarted" };
        var rig = Build("act_qualify", null, abandoned, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Equal(new[] { $"{Inst:D}:act_qualify:1", $"{Inst:D}:act_qualify:2" }, rig.Runs.Starts.Select(s => s.IdempotencyKey).ToArray());
        Assert.Equal(new[] { 1, 2 }, rig.Runs.Starts.Select(s => s.Attempt).ToArray());
        Assert.Equal("Qualify", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task A_repeat_visit_gets_its_own_key_and_its_retry_keeps_it()
    {
        // The ticket came back to the step: the first visit's stored run must not be handed back.
        var abandoned = Envelope("ftl-qualify.failed") with { Error = "abandoned: the agents service restarted" };
        var rig = Build("act_qualify", null, abandoned, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify") with { RunMarker = "visit2abc" }, "job-1");
        Assert.Equal(
            new[] { $"{Inst:D}:act_qualify:1:r-visit2abc", $"{Inst:D}:act_qualify:2:r-visit2abc" },
            rig.Runs.Starts.Select(s => s.IdempotencyKey).ToArray());
        Assert.Equal("Qualify", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task Abandoned_twice_does_not_loop_it_falls_to_the_failure_policy()
    {
        var abandoned = Envelope("ftl-qualify.failed") with { Error = "abandoned: x" };
        var rig = Build("act_qualify", null, abandoned);
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Equal(3, rig.Runs.Starts.Count); // the first run and two automatic re-runs, then the failure policy
        Assert.Equal("Needs review", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task A_non_transient_failure_is_not_retried_under_route_to_review()
    {
        var bad = Envelope("ftl-qualify.failed") with { Error = "validation: bad output" };
        var rig = Build("act_qualify", null, bad);
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Single(rig.Runs.Starts);
        Assert.Equal("Needs review", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task Retry_policy_runs_max_attempts_then_routes_to_the_failure_rule()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Retry, MaxAttempts = 3, RuleId = "r_needs_review" } };
        var bad = Envelope("ftl-qualify.failed") with { Error = "validation: bad output" };
        var rig = Build("act_qualify", node, bad);
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Equal(3, rig.Runs.Starts.Count);
        Assert.Equal("Needs review", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task Retry_policy_stops_retrying_as_soon_as_a_run_succeeds()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Retry, MaxAttempts = 3, RuleId = "r_needs_review" } };
        var bad = Envelope("ftl-qualify.failed") with { Error = "validation: bad output" };
        var rig = Build("act_qualify", node, bad, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        Assert.Equal(2, rig.Runs.Starts.Count);
        Assert.Equal("Qualify", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task Stop_policy_leaves_the_ticket_comments_and_fails_the_job()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Stop } };
        var bad = Envelope("ftl-qualify.failed") with { Error = "validation: bad output" };
        var rig = Build("act_qualify", node, bad);
        var ex = await Assert.ThrowsAsync<AgentStepStoppedException>(() => rig.Service.ExecuteAsync(Args("act_qualify"), "job-1"));
        Assert.Contains("validation", ex.Message);
        Assert.Empty(rig.Env.Moves);
        var comment = Assert.Single(rig.Env.Comments);
        Assert.Contains("stays on this step", comment.Text);
        Assert.Equal(rig.Env.Author, comment.By);
        Assert.Single(rig.Summary!.Upserts); // failed run still visible in lists
    }

    [Fact]
    public async Task Unrouted_outcome_under_stop_policy_stops_without_moving()
    {
        var node = Node("act_qualify") with { OnFailed = new AgentNodeFailurePolicy { Policy = AgentFailurePolicies.Stop } };
        var rig = Build("act_qualify", node, Envelope("ftl-qualify.qualify") with { Outcome = "WHAT" });
        await Assert.ThrowsAsync<AgentStepStoppedException>(() => rig.Service.ExecuteAsync(Args("act_qualify"), "j"));
        Assert.Empty(rig.Env.Moves);
    }

    [Fact]
    public async Task A_client_error_becomes_a_failed_run_and_follows_the_policy()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Runs.StartThrows = new AgentRunClientException("rejected", "422 bad request");
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        Assert.Single(rig.Runs.Starts); // "rejected" is not transient
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Contains("rejected: 422 bad request", move.Comments);
    }

    [Fact]
    public async Task A_run_that_never_finishes_is_a_timeout_failure()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.running"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Contains("timeout", move.Comments);
    }

    // ---- duplicate job guard

    [Fact]
    public async Task A_late_duplicate_job_for_a_ticket_that_already_left_the_node_does_nothing()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Env.OnActivity = false;
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-dup");
        Assert.Empty(rig.Runs.Starts);
        Assert.Empty(rig.Env.Moves);
        Assert.Empty(rig.Summary!.Upserts);
    }

    [Fact]
    public async Task Two_jobs_for_the_same_arrival_use_the_same_idempotency_key_and_only_the_first_moves()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-1");
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-2"); // the first move put the ticket elsewhere
        Assert.Single(rig.Env.Moves);
        Assert.Single(rig.Runs.Starts);
    }

    [Fact]
    public async Task A_ticket_that_left_during_the_run_is_not_moved_again()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        var checks = 0;
        // on the node for the start check, gone by the pre-move check
        var env = new FlipEnv(rig.Env, () => ++checks <= 1);
        var service = new AgentStepService(env, rig.Runs, StubProxy<IApAgentJobProgressService>.Create().Instance, MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 1, TransientWaitSeconds = 0 }), NullLogger<AgentStepService>.Instance);
        await service.ExecuteAsync(Args("act_qualify"), "j");
        Assert.Empty(rig.Env.Moves);
    }

    private sealed class FlipEnv(FakeEnv inner, Func<bool> onActivity) : IAgentStepEnvironment
    {
        public Task<AgentStepContext?> LoadAsync(Guid a, Guid b, string c, string? d, CancellationToken t) => inner.LoadAsync(a, b, c, d, t);
        public Task<IReadOnlyList<AgentInputFile>> ListFilesAsync(Guid a, Guid b, CancellationToken t) => inner.ListFilesAsync(a, b, t);
        public Task<byte[]?> TryReadSmallFileAsync(Guid a, string b, long c, CancellationToken t) => inner.TryReadSmallFileAsync(a, b, c, t);
        public Task<IReadOnlyDictionary<string, string>> LoadTicketValuesAsync(AgentStepContext a, Guid b, IReadOnlyCollection<string> c, CancellationToken t) => inner.LoadTicketValuesAsync(a, b, c, t);
        public Task<bool> IsTicketOnActivityAsync(Guid a, string b, CancellationToken t) => Task.FromResult(onActivity());
        public Task<SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep.MoveToNextStepCommandResult> MoveAsync(SaaSApp.Workflow.Application.Workflows.Commands.MoveToNextStep.MoveToNextStepCommand c, CancellationToken t) => inner.MoveAsync(c, t);
        public Task AddCommentAsync(Guid a, Guid b, string c, Guid d, CancellationToken t) => inner.AddCommentAsync(a, b, c, d, t);
        public Task<Guid?> ResolveCommentAuthorAsync(Guid a, CancellationToken t) => inner.ResolveCommentAuthorAsync(a, t);
    }

    // ---- mapper / summary robustness

    [Fact]
    public async Task A_mapper_failure_routes_by_the_failure_policy_instead_of_moving_with_half_a_form()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Mapper!.BuildThrows = new InvalidOperationException("column missing");
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Null(move.FormDataFields);
        Assert.Contains("column missing", move.Comments);
    }

    [Fact]
    public async Task A_summary_store_failure_does_not_block_the_move()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Summary!.UpsertThrows = true;
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        Assert.Single(rig.Env.Moves);
    }

    [Fact]
    public async Task Without_a_mapper_or_summary_store_the_node_still_routes()
    {
        var node = Node("act_qualify") with { Inputs = new AgentNodeInputs { Attachments = JsonSerializer.SerializeToElement("all") } };
        var rig = Build("act_qualify", node, Envelope("ftl-qualify.qualify"));
        var svc = new AgentStepService(rig.Env, rig.Runs, StubProxy<IApAgentJobProgressService>.Create().Instance, MsOptions.Create(new AgentEngineOptions { TransientWaitSeconds = 0 }), NullLogger<AgentStepService>.Instance);
        await svc.ExecuteAsync(Args("act_qualify"), "j");
        Assert.Equal("Qualify", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task Summary_row_carries_node_name_workflow_and_instance()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        var row = Assert.Single(rig.Summary!.Upserts);
        Assert.Equal(Wf, row.WorkflowId);
        Assert.Equal(Inst, row.InstanceId);
        Assert.Equal("act_qualify", row.ActivityId);
        Assert.Equal("QUALIFY", row.Outcome);
    }

    [Fact]
    public async Task Routing_by_duplicate_label_passes_the_explicit_target_to_move_next()
    {
        var steps = RfqSteps().ToList();
        var q = steps.First(s => s.ActivityId == "act_qualify");
        // make "Needs review" and "Qualify" the same label pointing to different targets
        var dup = WorkflowStepFor(q, """[{"Id":"r_qualify","ProceedAction":"Go","ToBlockId":"act_human_qualified"},{"Id":"r_needs_review","ProceedAction":"Go","ToBlockId":"act_human_review"},{"Id":"r_disqualify","ProceedAction":"DisQualify","ToBlockId":"act_end"}]""");
        steps[steps.IndexOf(q)] = dup;
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.needs_review"));
        rig.Env.Context = Context("act_qualify", Node("act_qualify"), steps);
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Go", move.Review);
        Assert.Equal("act_human_review", move.TargetActivityId);
    }

    private static SaaSApp.Workflow.Domain.Entities.WorkflowStep WorkflowStepFor(SaaSApp.Workflow.Domain.Entities.WorkflowStep like, string actions) =>
        SaaSApp.Workflow.Domain.Entities.WorkflowStep.Create(like.WorkflowId, like.Name, like.StepType, like.Order, activityId: like.ActivityId, stageType: like.StageType, actionsJson: actions);

    // ---- inputs

    private static AgentInputFile File(string name, string path, long size, int ageMinutes = 0) =>
        new(Guid.NewGuid(), name, path, size, null, DateTime.UtcNow.AddMinutes(-ageMinutes));

    private static JsonElement Inputs(Rig rig) => rig.Runs.Starts[0].Inputs;

    [Fact]
    public async Task Small_files_travel_as_base64_large_files_as_tenant_blob_paths_oldest_first()
    {
        var rig = Build("act_prep", null, Envelope("document-preparation.prepared"));
        rig.Env.Files.Add(File("big.pdf", "inbox/2026/big.pdf", 50_000_000, 1));
        rig.Env.Files.Add(File("rfq.eml", @"\inbox/2026/rfq.eml", 2_000, 5));
        rig.Env.SmallFiles["inbox/2026/rfq.eml"] = new byte[] { 1, 2, 3 };
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var files = Inputs(rig).GetProperty("files").EnumerateArray().ToList();
        Assert.Equal("rfq.eml", files[0].GetProperty("name").GetString());
        Assert.Equal(Convert.ToBase64String(new byte[] { 1, 2, 3 }), files[0].GetProperty("content_b64").GetString());
        Assert.False(files[0].TryGetProperty("blob_path", out _));
        Assert.Equal("big.pdf", files[1].GetProperty("name").GetString());
        Assert.Equal("inbox/2026/big.pdf", files[1].GetProperty("blob_path").GetString());
        Assert.False(files[1].TryGetProperty("content_b64", out _));
    }

    [Fact]
    public async Task A_file_in_connected_storage_travels_as_base64_whatever_its_size()
    {
        var rig = Build("act_prep", null, Envelope("document-preparation.prepared"));
        var item = Guid.NewGuid();
        rig.Env.Files.Add(File("scan.pdf", "Invoices/scan.pdf", 5_000_000) with { RepositoryId = Guid.NewGuid(), ItemId = item });
        rig.Env.ConnectedFiles[item] = new byte[] { 4, 5, 6 };
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var file = Assert.Single(Inputs(rig).GetProperty("files").EnumerateArray());
        Assert.Equal(Convert.ToBase64String(new byte[] { 4, 5, 6 }), file.GetProperty("content_b64").GetString());
        Assert.False(file.TryGetProperty("blob_path", out _));
    }

    [Fact]
    public async Task A_small_file_that_cannot_be_read_falls_back_to_its_blob_path()
    {
        var rig = Build("act_prep", null, Envelope("document-preparation.prepared"));
        rig.Env.Files.Add(File("a.pdf", "inbox/a.pdf", 100));
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        Assert.Equal("inbox/a.pdf", Inputs(rig).GetProperty("files")[0].GetProperty("blob_path").GetString());
    }

    [Fact]
    public async Task Attachment_selection_by_id_or_name_and_unusable_paths_are_skipped()
    {
        var a = File("a.pdf", "inbox/a.pdf", 10_000_000);
        var b = File("b.pdf", "inbox/b.pdf", 10_000_000);
        var evil = File("c.pdf", "../other-tenant/c.pdf", 10_000_000);
        var node = Node("act_prep") with { Inputs = new AgentNodeInputs { Attachments = JsonSerializer.SerializeToElement(new[] { b.Id.ToString("D"), "c.pdf" }) } };
        var rig = Build("act_prep", node, Envelope("document-preparation.prepared"));
        rig.Env.Files.AddRange(new[] { a, b, evil });
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var files = Inputs(rig).GetProperty("files").EnumerateArray().ToList();
        Assert.Single(files);
        Assert.Equal("b.pdf", files[0].GetProperty("name").GetString());
    }

    [Fact]
    public async Task Rerun_leaves_out_documents_the_user_unticked()
    {
        var a = File("a.pdf", "inbox/a.pdf", 10_000_000);
        var b = File("b.pdf", "inbox/b.pdf", 10_000_000);
        var rig = Build("act_prep", null, Envelope("document-preparation.prepared"));
        rig.Env.Files.AddRange(new[] { a, b });
        await rig.Service.RerunAsync(new AgentRerunRequest(
            Tenant, User, Wf, Inst, "act_prep", ExcludeDocIds: new[] { a.Id.ToString("D") }));
        var files = Inputs(rig).GetProperty("files").EnumerateArray().ToList();
        Assert.Single(files);
        Assert.Equal("b.pdf", files[0].GetProperty("name").GetString());
    }

    [Theory]
    [InlineData("inbox/a.pdf", "inbox/a.pdf")]
    [InlineData("/inbox/a.pdf", "inbox/a.pdf")]
    [InlineData(@"inbox\sub\a.pdf", "inbox/sub/a.pdf")]
    [InlineData("a/../b", null)]
    [InlineData("inbox/RFQ #12.pdf", null)]
    [InlineData("inbox/what?.pdf", null)]
    [InlineData("inbox//a.pdf", null)]
    [InlineData("inbox/./a.pdf", null)]
    [InlineData("inbox/a.pdf/", null)]
    [InlineData("https://x/y", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void Blob_paths_are_normalised_for_the_agents(string? input, string? expected) =>
        Assert.Equal(expected, AgentStepService.NormalizeBlobPath(input));

    [Fact]
    public async Task Inline_files_stay_within_the_budget()
    {
        var rig = Build("act_prep", null, Envelope("document-preparation.prepared"));
        for (var i = 0; i < 5; i++)
        {
            rig.Env.Files.Add(File($"f{i}.pdf", $"p/f{i}.pdf", 900_000, 10 - i));
            rig.Env.SmallFiles[$"p/f{i}.pdf"] = new byte[900_000];
        }

        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var files = Inputs(rig).GetProperty("files").EnumerateArray().ToList();
        Assert.Equal(3, files.Count(f => f.TryGetProperty("content_b64", out _))); // 3 x 0.9 MB <= 3 MB
        Assert.Equal(2, files.Count(f => f.TryGetProperty("blob_path", out _)));
    }

    // ---- form note (inputs.formNote)

    private static string FormNoteText(JsonElement file) =>
        System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(file.GetProperty("content_b64").GetString()!));

    private static AgentNodeSettings FormNoteNode(string? mode = AgentFormNoteModes.On) =>
        Node("act_prep") with { Inputs = new AgentNodeInputs { FormNote = mode } };

    [Fact]
    public async Task A_form_ticket_without_email_gets_its_answers_as_Form_md_after_the_attachments()
    {
        var rig = Build("act_prep", FormNoteNode(), Envelope("document-preparation.prepared"));
        rig.Env.Files.Add(File("site-photo.pdf", "inbox/site-photo.pdf", 10_000_000));
        rig.Env.FormAnswers.Add(new AgentFormAnswer("Project / site", "Project A"));
        rig.Env.FormAnswers.Add(new AgentFormAnswer("Survey completed by", "Raja"));
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var files = Inputs(rig).GetProperty("files").EnumerateArray().ToList();
        Assert.Equal(2, files.Count);
        Assert.Equal("site-photo.pdf", files[0].GetProperty("name").GetString());
        Assert.Equal(AgentFormNote.FileName, files[1].GetProperty("name").GetString());
        var text = FormNoteText(files[1]);
        Assert.Contains("- **Project / site**: Project A", text);
        Assert.Contains("- **Survey completed by**: Raja", text);
    }

    [Fact]
    public async Task A_ticket_with_an_email_gets_no_form_note()
    {
        var rig = Build("act_prep", FormNoteNode(), Envelope("document-preparation.prepared"));
        rig.Env.Files.Add(File("RFQ.EML", "inbox/rfq.eml", 10_000_000));
        rig.Env.FormAnswers.Add(new AgentFormAnswer("Project / site", "Project A"));
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var files = Inputs(rig).GetProperty("files").EnumerateArray().ToList();
        Assert.Single(files);
        Assert.Equal(0, rig.Env.FormAnswerCalls);
    }

    [Theory]
    [InlineData(null)] // existing nodes have no setting: their inputs stay exactly as before
    [InlineData("off")]
    [InlineData("auto")]
    public async Task The_form_note_is_off_unless_the_node_turned_it_on(string? mode)
    {
        var rig = Build("act_prep", FormNoteNode(mode), Envelope("document-preparation.prepared"));
        rig.Env.FormAnswers.Add(new AgentFormAnswer("Project / site", "Project A"));
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        Assert.Empty(Inputs(rig).GetProperty("files").EnumerateArray());
        Assert.Equal(0, rig.Env.FormAnswerCalls);
    }

    [Fact]
    public async Task No_filled_answers_means_no_form_note()
    {
        var rig = Build("act_prep", FormNoteNode(), Envelope("document-preparation.prepared"));
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        Assert.Empty(Inputs(rig).GetProperty("files").EnumerateArray());
        Assert.Equal(1, rig.Env.FormAnswerCalls);
    }

    [Fact]
    public async Task A_form_that_cannot_be_read_leaves_the_note_out_and_the_agent_still_runs()
    {
        var rig = Build("act_prep", FormNoteNode(), Envelope("document-preparation.prepared"));
        rig.Env.Files.Add(File("a.pdf", "inbox/a.pdf", 10_000_000));
        rig.Env.FormAnswersThrow = new InvalidOperationException("form table missing");
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var files = Inputs(rig).GetProperty("files").EnumerateArray().ToList();
        Assert.Single(files);
        Assert.Equal("a.pdf", files[0].GetProperty("name").GetString());
    }

    [Fact]
    public async Task Configured_fields_become_top_level_inputs_and_reserved_keys_are_ignored()
    {
        var node = Node("act_prep") with { Inputs = new AgentNodeInputs { Fields = new() { ["subject"] = "ticket.subject", ["files"] = "ticket.from", ["amount"] = "form.ctl_amount" } } };
        var rig = Build("act_prep", node, Envelope("document-preparation.prepared"));
        rig.Env.TicketValues["ticket.subject"] = "RFQ 42";
        await rig.Service.ExecuteAsync(Args("act_prep"), "j");
        var inputs = Inputs(rig);
        Assert.Equal("RFQ 42", inputs.GetProperty("subject").GetString());
        Assert.Equal("", inputs.GetProperty("amount").GetString());
        Assert.Equal(JsonValueKind.Array, inputs.GetProperty("files").ValueKind);
    }

    [Fact]
    public async Task Upstream_step_input_is_the_stored_run_of_that_node()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        // a stored Document Preparation run for this ticket
        var prepEnv = Envelope("document-preparation.partial");
        var prepRun = new FakeRuns(prepEnv);
        var started = await prepRun.StartAsync(new AgentRunRequest { AgentSlug = "document-preparation" });
        rig.Summary!.Rows[(Inst, "act_prep")] = new AgentTicketSummaryRow(Inst, "act_prep", Wf, "Prep", "document-preparation", 1, Guid.Parse(started.RunId), "succeeded", "PARTIAL", null, null, null, null, null, null, null, DateTimeOffset.UtcNow, DateTimeOffset.UtcNow);
        var combined = new CompositeRuns(rig.Runs, prepRun);
        var (progress, _) = StubProxy<IApAgentJobProgressService>.Create();
        var svc = new AgentStepService(rig.Env, combined, progress, MsOptions.Create(new AgentEngineOptions { PollIntervalMs = 1, TransientWaitSeconds = 0 }), NullLogger<AgentStepService>.Instance, rig.Mapper, rig.Summary, rig.Summary);
        await svc.ExecuteAsync(Args("act_qualify"), "j");
        var prep = Inputs(rig).GetProperty("steps").GetProperty("prep");
        Assert.Equal("succeeded", prep.GetProperty("status").GetString());
        Assert.Equal("PARTIAL", prep.GetProperty("outcome").GetString());
        Assert.Equal(JsonValueKind.Object, prep.GetProperty("output").ValueKind);
        Assert.Equal("Qualify", Assert.Single(rig.Env.Moves).Review);
    }

    [Fact]
    public async Task A_missing_upstream_run_fails_this_node_it_is_never_silently_empty()
    {
        var rig = Build("act_qualify", null, false, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j"); // no stored prep row
        Assert.Empty(rig.Runs.Starts);
        var move = Assert.Single(rig.Env.Moves);
        Assert.Equal("Needs review", move.Review);
        Assert.Contains("bad_input", move.Comments);
        Assert.Contains("act_prep", move.Comments);
    }

    private sealed class CompositeRuns(IAgentRunClient primary, IAgentRunClient other) : IAgentRunClient
    {
        public Task<AgentRunStartResult> StartAsync(AgentRunRequest r, CancellationToken t = default) => primary.StartAsync(r, t);
        public async Task<AgentRunEnvelope?> GetAsync(string id, CancellationToken t = default) => await primary.GetAsync(id, t) ?? await other.GetAsync(id, t);
        public Task<AgentRunEnvelope> WaitAsync(string id, TimeSpan x, CancellationToken t = default) => primary.WaitAsync(id, x, t);
    }

    [Fact]
    public async Task Job_progress_is_reported_for_the_job_id()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-9");
        Assert.Contains(rig.Progress.Calls, c => c.Method == "UpdateProgressAsync" && (string?)c.Args[0] == "job-9");
    }

    [Fact]
    public async Task A_step_that_is_not_an_agent_step_is_refused()
    {
        var rig = Build("act_human_review", Node("act_prep"), Envelope("ftl-qualify.qualify"));
        await Assert.ThrowsAsync<InvalidOperationException>(() => rig.Service.ExecuteAsync(Args("act_human_review"), "j"));
    }

    // ---- rerun

    [Fact]
    public async Task Rerun_writes_the_form_with_protected_fields_and_never_moves_by_default()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        var result = await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify"));
        Assert.Empty(rig.Env.Moves);
        Assert.False(result.Moved);
        Assert.Equal("QUALIFY", result.Outcome);
        Assert.Equal(new[] { "ctl_reasoning" }, result.Mapping.Written);
        Assert.Equal(new[] { "ctl_company" }, result.Mapping.SkippedProtected);
        var written = Assert.Single(rig.Mapper!.Written);
        Assert.True(written.IsRerun);
        Assert.Empty(rig.Mapper.Built);
        var start = Assert.Single(rig.Runs.Starts);
        Assert.Equal("rerun", start.SourceKind);
        Assert.Contains(":r-", start.IdempotencyKey); // a new run, never the stored one
        Assert.True(AgentRunKeys.IsValid(start.IdempotencyKey)); // the agents answer 422 to anything else
        Assert.Equal(2, result.Attempt);
        Assert.Single(rig.Summary!.Upserts);
    }

    [Fact]
    public async Task Two_reruns_never_share_an_idempotency_key()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify"));
        await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify"));
        Assert.NotEqual(rig.Runs.Starts[0].IdempotencyKey, rig.Runs.Starts[1].IdempotencyKey);
    }

    [Fact]
    public async Task Rerun_does_not_write_the_form_for_a_review_or_failed_run()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.review-after-repairs"));
        var result = await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify"));
        Assert.Equal(AgentRunStatuses.Review, result.Status);
        Assert.Empty(rig.Mapper!.Written);
        Assert.Empty(rig.Env.Moves);
    }

    [Fact]
    public async Task Rerun_moves_only_with_confirmation_and_while_the_ticket_is_on_the_node()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        var result = await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify", ConfirmMove: true));
        Assert.True(result.Moved);
        Assert.Equal("Qualify", Assert.Single(rig.Env.Moves).Review);
        Assert.True(rig.Mapper!.Built[0].IsRerun); // protected fields still respected when it moves

        var rig2 = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig2.Env.OnActivity = false; // ticket is elsewhere now
        var r2 = await rig2.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify", ConfirmMove: true));
        Assert.False(r2.Moved);
        Assert.Empty(rig2.Env.Moves);
        Assert.Single(rig2.Mapper!.Written);
    }

    [Fact]
    public async Task Rerun_node_note_override_is_sent()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify", NodeNote: "look at page 7"));
        Assert.Equal("look at page 7", rig.Runs.Starts[0].NodeNote);
    }

    [Theory]
    [InlineData(null, AgentOcrModes.Auto)]
    [InlineData("auto", AgentOcrModes.Auto)]
    [InlineData("OFF", AgentOcrModes.Off)]
    [InlineData("something", AgentOcrModes.Auto)]
    public async Task Node_ocr_setting_is_sent_with_the_run_and_defaults_to_auto(string? setting, string expected)
    {
        var node = Node("act_qualify") with { Inputs = new AgentNodeInputs { Attachments = JsonSerializer.SerializeToElement("all"), Ocr = setting } };
        var rig = Build("act_qualify", node, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        Assert.Equal(expected, rig.Runs.Starts[0].Ocr);
    }

    [Fact]
    public async Task Rerun_of_an_unknown_step_is_not_found()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Env.Context = null;
        await Assert.ThrowsAsync<KeyNotFoundException>(() => rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "nope")));
    }

    // ---- instance runs

    [Fact]
    public async Task Instance_runs_list_the_latest_run_of_each_node_and_can_filter_by_node()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        await rig.Service.ExecuteAsync(Args("act_qualify"), "j");
        var all = await rig.Service.ListInstanceRunsAsync(Wf, Inst, null);
        Assert.Equal(new[] { "act_prep", "act_qualify" }, all.Select(r => r.ActivityId).OrderBy(x => x).ToArray());
        var one = Assert.Single(await rig.Service.ListInstanceRunsAsync(Wf, Inst, "act_qualify"));
        Assert.Equal("QUALIFY", one.Run.Outcome);
        Assert.Empty(await rig.Service.ListInstanceRunsAsync(Wf, Guid.NewGuid(), null));
    }

    // ---- a run-less failure never replaces a good summary row; a row without a readable run is never dropped

    private static AgentTicketSummaryRow GoodRow(Guid runId) =>
        new(Inst, "act_qualify", Wf, "Qualify", "ftl-qualify", 2, runId, "succeeded", "QUALIFY", null, null, null, null, null, null, 0.9m, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddMinutes(-5));

    [Fact]
    public async Task A_rerun_that_fails_without_a_run_record_keeps_the_previous_row_and_reports_the_error()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        var goodRun = Guid.Parse(rig.Runs.Seed(Envelope("ftl-qualify.qualify")));
        rig.Summary!.Rows[(Inst, "act_qualify")] = GoodRow(goodRun);
        rig.Runs.StartThrows = new AgentRunClientException("agents_unavailable", "the agents service refused the request", 502);

        var result = await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify"));

        Assert.Equal(AgentRunStatuses.Failed, result.Status);
        Assert.Contains("agents_unavailable", result.Run.Error);
        Assert.Empty(rig.Summary.Upserts);                                  // nothing overwritten
        Assert.Equal(goodRun, rig.Summary.Rows[(Inst, "act_qualify")].RunId); // the last good result stays on the ticket
        var run = Assert.Single(await rig.Service.ListInstanceRunsAsync(Wf, Inst, "act_qualify"));
        Assert.Equal("QUALIFY", run.Run.Outcome);
    }

    [Fact]
    public async Task The_job_path_also_keeps_the_previous_row_when_a_run_fails_without_a_record()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        var goodRun = Guid.Parse(rig.Runs.Seed(Envelope("ftl-qualify.qualify")));
        rig.Summary!.Rows[(Inst, "act_qualify")] = GoodRow(goodRun);
        rig.Runs.StartThrows = new AgentRunClientException("agents_unavailable", "down", 503);

        await rig.Service.ExecuteAsync(Args("act_qualify"), "job-late");

        Assert.Empty(rig.Summary.Upserts);
        Assert.Equal(goodRun, rig.Summary.Rows[(Inst, "act_qualify")].RunId);
    }

    [Fact]
    public async Task A_first_run_that_fails_without_a_record_is_stored_and_shown_as_failed_not_hidden()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Runs.StartThrows = new AgentRunClientException("agents_unavailable", "down", 503);

        await rig.Service.RerunAsync(new AgentRerunRequest(Tenant, User, Wf, Inst, "act_qualify"));

        var row = Assert.Single(rig.Summary!.Upserts);
        Assert.Equal(Guid.Empty, row.RunId);
        var run = Assert.Single(await rig.Service.ListInstanceRunsAsync(Wf, Inst, "act_qualify"));
        Assert.Equal(AgentRunStatuses.Failed, run.Run.Status);
        Assert.StartsWith("run_not_started", run.Run.Error);
        Assert.Equal("ftl-qualify", run.Run.Agent);
    }

    [Fact]
    public async Task A_row_whose_run_record_cannot_be_read_is_listed_from_the_row()
    {
        var rig = Build("act_qualify", null, Envelope("ftl-qualify.qualify"));
        rig.Summary!.Rows[(Inst, "act_qualify")] = GoodRow(Guid.NewGuid()); // no such run in the agents
        var run = Assert.Single(await rig.Service.ListInstanceRunsAsync(Wf, Inst, "act_qualify"));
        Assert.Equal("succeeded", run.Run.Status);
        Assert.Equal("QUALIFY", run.Run.Outcome);
        Assert.Equal(2, run.Run.AgentVersion);
        Assert.Contains(run.Run.Warnings, w => w.Msg!.Contains("not available"));
    }

    // ---- comment builder (pure)

    [Fact]
    public void Failed_run_comment_names_the_error()
    {
        var decision = new AgentRouteDecision(AgentDecision.Route, "r", "Needs review", null, "x", true);
        var text = AgentStepService.BuildComment(Node("act_qualify"), Envelope("ftl-qualify.failed"), decision, null);
        Assert.Contains("could not finish: model_timeout", text);
        Assert.EndsWith("Sent to review.", text);
    }
}

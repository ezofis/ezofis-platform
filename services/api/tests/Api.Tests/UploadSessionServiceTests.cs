using System.Text.Json;
using SaaSApp.Api.Services.Files;

namespace SaaSApp.Api.Tests;

/// <summary>
/// Upload sessions (MCP design 7.4, 9.4): signed single-use URLs that take exactly the declared bytes, owner-only sessions,
/// tenant scoping, live targets behind a confirmation, chunked uploads, staged uploads for S8, expiry and clean-up.
/// </summary>
public class UploadSessionServiceTests
{
    private static JsonElement Target(object value) => JsonSerializer.SerializeToElement(value);

    private static FinishUploadRequest Finish(object target, bool confirm = false) => new() { Target = Target(target), ConfirmLive = confirm ? true : null };

    [Fact]
    public async Task Start_answers_a_signed_single_put_url_for_the_declared_file()
    {
        using var h = new FilesHarness();
        var (id, token, body) = await h.StartAsync(1000, sha: new string('a', 64));

        Assert.StartsWith(FilesHarness.Base + "/api/files/u/", body.GetProperty("put_url").GetString());
        Assert.Equal("PUT", body.GetProperty("method").GetString());
        Assert.Equal(1000, body.GetProperty("max_bytes").GetInt64());
        Assert.Equal("application/pdf", body.GetProperty("headers").GetProperty("Content-Type").GetString());
        Assert.Equal(JsonValueKind.Null, body.GetProperty("chunked").ValueKind);
        Assert.True(h.Tokens.TryReadUpload(token, out var t));
        Assert.Equal((FilesHarness.TenantA, id, FilesHarness.Alice), (t!.TenantId, t.UploadId, t.UserId));
        Assert.Equal(h.Clock.Now.AddMinutes(60), t.ExpiresAt);
        Assert.Equal(UploadStates.Waiting, h.Store.Peek(TenantMap.ConnectionOf(FilesHarness.TenantA), id)!.State);
    }

    [Theory]
    [InlineData("pictures", 10L, null, 422, "invalid")]
    [InlineData("repository", 0L, null, 422, "invalid")]
    [InlineData("agent_test_file", 50L * 1024 * 1024 + 1, null, 413, "upload_too_large")]
    [InlineData("repository", 10L, "not-a-hash", 422, "invalid")]
    public async Task Start_refuses_bad_declarations(string purpose, long size, string? sha, int status, string error)
    {
        using var h = new FilesHarness();
        var outcome = await h.Uploads.StartAsync(h.Caller(), new StartUploadRequest { FileName = "a.pdf", SizeBytes = size, Purpose = purpose, Sha256 = sha }, FilesHarness.Base, default);
        Assert.Equal(status, outcome.Status);
        Assert.Equal(error, FilesHarness.Error(outcome));
    }

    [Fact]
    public async Task File_names_lose_folders_and_control_characters()
    {
        Assert.Equal("passwd", UploadSessionService.CleanFileName("../../etc/passwd"));
        Assert.Equal("report.pdf", UploadSessionService.CleanFileName("C:\\Users\\x\\report.pdf"));
        Assert.Equal("ab.txt", UploadSessionService.CleanFileName("a\u0000b.txt"));
        Assert.Null(UploadSessionService.CleanFileName(" .. "));
        using var h = new FilesHarness();
        var outcome = await h.Uploads.StartAsync(h.Caller(), new StartUploadRequest { FileName = "../", SizeBytes = 5, Purpose = "staged" }, FilesHarness.Base, default);
        Assert.Equal(422, outcome.Status);
    }

    [Fact]
    public async Task A_person_can_have_only_so_many_open_uploads()
    {
        using var h = new FilesHarness();
        h.Options.MaxOpenUploadsPerUser = 2;
        await h.StartAsync(10);
        await h.StartAsync(10);
        var third = await h.Uploads.StartAsync(h.Caller(), new StartUploadRequest { FileName = "c.pdf", SizeBytes = 10, Purpose = "repository" }, FilesHarness.Base, default);
        Assert.Equal(429, third.Status);
        Assert.Equal("too_many_uploads", FilesHarness.Error(third));
        // Bob is not limited by Alice's uploads.
        await h.StartAsync(10, caller: h.Caller(user: FilesHarness.Bob));
    }

    [Fact]
    public async Task The_url_takes_exactly_the_declared_bytes_once()
    {
        using var h = new FilesHarness();
        var bytes = FilesHarness.Bytes(1000);
        var (id, token, _) = await h.StartAsync(1000, sha: FilesHarness.Sha(bytes));

        var put = await h.PutAsync(token, bytes);
        Assert.Equal(200, put.Status);
        var body = FilesHarness.Json(put);
        Assert.Equal("received", body.GetProperty("state").GetString());
        Assert.True(body.GetProperty("sha256_ok").GetBoolean());

        var again = await h.PutAsync(token, bytes);
        Assert.Equal(409, again.Status);
        Assert.Equal("upload_used", FilesHarness.Error(again));

        var status = FilesHarness.Json(await h.Uploads.StatusAsync(h.Caller(), id, default));
        Assert.Equal("received", status.GetProperty("state").GetString());
        Assert.Equal(1000, status.GetProperty("received_bytes").GetInt64());
    }

    [Fact]
    public async Task More_bytes_than_declared_are_refused_and_close_the_upload()
    {
        using var h = new FilesHarness();
        var (id, token, _) = await h.StartAsync(100);

        var put = await h.PutAsync(token, FilesHarness.Bytes(101));
        Assert.Equal(413, put.Status);
        Assert.Equal("upload_too_large", FilesHarness.Error(put));
        Assert.Equal(UploadStates.Rejected, h.Store.Peek(TenantMap.ConnectionOf(FilesHarness.TenantA), id)!.State);
        Assert.Equal(0, h.FilesOnDisk());

        // A Content-Length over the declared size is refused before anything is read.
        var (_, token2, _) = await h.StartAsync(100);
        Assert.Equal(413, (await h.PutAsync(token2, FilesHarness.Bytes(10), contentLength: 5000)).Status);
    }

    [Fact]
    public async Task Fewer_bytes_or_other_bytes_than_declared_are_refused()
    {
        using var h = new FilesHarness();
        var (_, shortToken, _) = await h.StartAsync(100);
        var shortPut = await h.PutAsync(shortToken, FilesHarness.Bytes(99));
        Assert.Equal(422, shortPut.Status);
        Assert.Equal("size_mismatch", FilesHarness.Error(shortPut));

        var declared = FilesHarness.Bytes(100);
        var (id, shaToken, _) = await h.StartAsync(100, sha: FilesHarness.Sha(declared));
        var other = await h.PutAsync(shaToken, FilesHarness.Bytes(100, seed: 99));
        Assert.Equal(422, other.Status);
        Assert.Equal("sha256_mismatch", FilesHarness.Error(other));
        Assert.Equal(UploadStates.Rejected, h.Store.Peek(TenantMap.ConnectionOf(FilesHarness.TenantA), id)!.State);
        Assert.Equal(0, h.FilesOnDisk());
    }

    [Fact]
    public async Task Forged_tampered_or_expired_tokens_are_refused()
    {
        using var h = new FilesHarness();
        var (_, token, _) = await h.StartAsync(10);

        foreach (var bad in new[] { "", "abc", token + "x", "x" + token, token.Replace('.', '!'), token[..^2] + (token[^2] == 'A' ? "BB" : "AA") })
            Assert.Equal("upload_link_invalid", FilesHarness.Error(await h.PutAsync(bad, FilesHarness.Bytes(10))));

        // A token for an organization the platform does not know.
        var unknownTenant = h.Tokens.CreateUpload(new UploadToken(Guid.NewGuid(), Guid.NewGuid(), FilesHarness.Alice, h.Clock.Now.AddMinutes(5)));
        Assert.Equal("upload_link_invalid", FilesHarness.Error(await h.PutAsync(unknownTenant, FilesHarness.Bytes(10))));

        // Signed with another key.
        var other = new FilesHarness();
        other.Options.LinkSigningKey = "not-a-real-value-other-files-key-000000";
        var foreign = other.Tokens.CreateUpload(new UploadToken(FilesHarness.TenantA, Guid.NewGuid(), FilesHarness.Alice, h.Clock.Now.AddMinutes(5)));
        Assert.Equal("upload_link_invalid", FilesHarness.Error(await h.PutAsync(foreign, FilesHarness.Bytes(10))));
        other.Dispose();

        var expired = h.Tokens.CreateUpload(new UploadToken(FilesHarness.TenantA, Guid.NewGuid(), FilesHarness.Alice, h.Clock.Now.AddSeconds(-1)));
        Assert.False(h.Tokens.TryReadUpload(expired, out _));
    }

    [Fact]
    public async Task An_upload_token_names_one_organization_and_cannot_reach_another()
    {
        using var h = new FilesHarness();
        var (idInA, _, _) = await h.StartAsync(10);

        // A valid token for tenant B naming tenant A's upload id finds nothing: each organization has its own rows.
        var crossed = h.Tokens.CreateUpload(new UploadToken(FilesHarness.TenantB, idInA, FilesHarness.Alice, h.Clock.Now.AddMinutes(5)));
        Assert.Equal("upload_link_invalid", FilesHarness.Error(await h.PutAsync(crossed, FilesHarness.Bytes(10))));

        // Same upload id, someone else's token in the same organization.
        var otherUser = h.Tokens.CreateUpload(new UploadToken(FilesHarness.TenantA, idInA, FilesHarness.Bob, h.Clock.Now.AddMinutes(5)));
        Assert.Equal("upload_link_invalid", FilesHarness.Error(await h.PutAsync(otherUser, FilesHarness.Bytes(10))));

        // Status, finish and cancel are for the owner, in the owner's organization.
        Assert.Equal(404, (await h.Uploads.StatusAsync(h.Caller(user: FilesHarness.Bob), idInA, default)).Status);
        Assert.Equal(404, (await h.Uploads.StatusAsync(h.Caller(tenant: FilesHarness.TenantB), idInA, default)).Status);
        Assert.Equal(404, (await h.Uploads.FinishAsync(h.Caller(user: FilesHarness.Bob), idInA, Finish(new { kind = "repository" }), default)).Status);
        Assert.Equal(404, (await h.Uploads.CancelAsync(h.Caller(tenant: FilesHarness.TenantB), idInA, default)).Status);
    }

    [Fact]
    public async Task Finishing_files_the_bytes_into_the_target_and_removes_the_staged_copy()
    {
        using var h = new FilesHarness();
        var bytes = FilesHarness.Bytes(300);
        var (id, token, _) = await h.StartAsync(300);

        var early = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository", repository_id = Guid.NewGuid() }), default);
        Assert.Equal("upload_not_received", FilesHarness.Error(early));

        await h.PutAsync(token, bytes);
        var done = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository", repository_id = Guid.NewGuid() }), default);
        Assert.Equal(200, done.Status);
        var body = FilesHarness.Json(done);
        Assert.Equal("repository", body.GetProperty("target").GetString());
        Assert.Equal("11111111-2222-4333-8444-555555555555", body.GetProperty("item_id").GetString());
        Assert.Equal(300, body.GetProperty("file").GetProperty("size").GetInt64());

        var call = Assert.Single(h.Finisher.Calls);
        Assert.Equal(bytes, call.Bytes);
        Assert.Equal("invoice.pdf", call.FileName);
        Assert.Equal(0, h.FilesOnDisk());

        // A retry after a timeout answers the first result and files nothing twice.
        var again = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository", repository_id = Guid.NewGuid() }), default);
        Assert.Equal(200, again.Status);
        Assert.True(FilesHarness.Json(again).GetProperty("already_finished").GetBoolean());
        Assert.Single(h.Finisher.Calls);
    }

    [Theory]
    [InlineData("request_attachment")]
    [InlineData("request_attachment_version")]
    [InlineData("form_master_file")]
    [InlineData("data_table_import")]
    [InlineData("connector_drive")]
    public async Task Live_targets_need_the_persons_confirmation(string kind)
    {
        using var h = new FilesHarness();
        var (id, token, _) = await h.StartAsync(20, purpose: kind);
        await h.PutAsync(token, FilesHarness.Bytes(20));

        var refused = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind }), default);
        Assert.Equal(409, refused.Status);
        Assert.Equal("target_is_live", FilesHarness.Error(refused));
        Assert.Empty(h.Finisher.Calls);

        var confirmed = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind }, confirm: true), default);
        Assert.Equal(200, confirmed.Status);
        Assert.Single(h.Finisher.Calls);
    }

    [Fact]
    public async Task Replacing_the_rows_of_a_data_table_says_so_in_the_confirmation()
    {
        using var h = new FilesHarness();
        var (id, token, _) = await h.StartAsync(20, purpose: "data_table_import");
        await h.PutAsync(token, FilesHarness.Bytes(20));
        var table = Guid.NewGuid();

        var add = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "data_table_import", table_id = table }), default);
        var replace = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "data_table_import", table_id = table, mode = "REPLACE" }), default);

        Assert.Equal(409, add.Status);
        Assert.Equal(409, replace.Status);
        Assert.DoesNotContain("replaced", JsonSerializer.Serialize(add.Body));
        Assert.Contains("removed and replaced", JsonSerializer.Serialize(replace.Body));
        Assert.Empty(h.Finisher.Calls);
    }

    [Theory]
    [InlineData("repository", "staged")]
    [InlineData("agent_test_file", "repository")]
    [InlineData("request_start", "request_attachment")]
    public async Task The_target_must_match_the_declared_purpose(string purpose, string kind)
    {
        using var h = new FilesHarness();
        var (id, token, _) = await h.StartAsync(5, purpose: purpose);
        await h.PutAsync(token, FilesHarness.Bytes(5));
        var outcome = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind }, confirm: true), default);
        Assert.Equal(422, outcome.Status);
        Assert.Empty(h.Finisher.Calls);
    }

    [Fact]
    public async Task A_refusal_of_the_target_keeps_the_upload_for_another_try()
    {
        using var h = new FilesHarness();
        var (id, token, _) = await h.StartAsync(5);
        await h.PutAsync(token, FilesHarness.Bytes(5));
        h.Finisher.Next = FinishResult.Refused(FilesOutcome.Forbidden("You may not upload files into this repository."));

        var refused = await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository", repository_id = Guid.NewGuid() }), default);
        Assert.Equal(403, refused.Status);
        Assert.Equal(UploadStates.Received, h.Store.Peek(TenantMap.ConnectionOf(FilesHarness.TenantA), id)!.State);

        h.Finisher.Next = null;
        Assert.Equal(200, (await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository", repository_id = Guid.NewGuid() }), default)).Status);
    }

    [Fact]
    public async Task Big_files_arrive_in_chunks_in_any_order()
    {
        using var h = new FilesHarness();
        h.Options.SinglePutMaxBytes = 1024;
        h.Options.ChunkBytes = 1024 * 1024;
        var bytes = FilesHarness.Bytes(1024 * 1024 + 1500);
        var (id, token, body) = await h.StartAsync(bytes.Length, sha: FilesHarness.Sha(bytes));

        var chunked = body.GetProperty("chunked");
        Assert.Equal(2, chunked.GetProperty("chunks").GetInt32());
        Assert.EndsWith("?chunk={n}", chunked.GetProperty("url_template").GetString());

        Assert.Equal(422, (await h.PutAsync(token, bytes)).Status); // whole file without ?chunk=
        Assert.Equal(422, (await h.PutAsync(token, bytes[..10], chunk: 2)).Status); // no such chunk
        Assert.Equal("chunk_size_mismatch", FilesHarness.Error(await h.PutAsync(token, bytes[(1024 * 1024)..^1], chunk: 1)));

        var last = await h.PutAsync(token, bytes[(1024 * 1024)..], chunk: 1);
        Assert.Equal("receiving", FilesHarness.Json(last).GetProperty("state").GetString());
        var status = FilesHarness.Json(await h.Uploads.StatusAsync(h.Caller(), id, default));
        Assert.Equal(1, status.GetProperty("chunks").GetProperty("received").GetInt32());
        Assert.Equal(0, status.GetProperty("chunks").GetProperty("missing")[0].GetInt32());

        var first = await h.PutAsync(token, bytes[..(1024 * 1024)], chunk: 0);
        Assert.Equal("received", FilesHarness.Json(first).GetProperty("state").GetString());
        Assert.True(FilesHarness.Json(first).GetProperty("sha256_ok").GetBoolean());

        await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository", repository_id = Guid.NewGuid() }), default);
        Assert.Equal(bytes, Assert.Single(h.Finisher.Calls).Bytes);
    }

    [Fact]
    public async Task Staged_uploads_are_used_once_by_their_owner()
    {
        using var h = new FilesHarness();
        var bytes = FilesHarness.Bytes(64);
        var (id, token, _) = await h.StartAsync(64, purpose: UploadPurposes.RequestStart);
        await h.PutAsync(token, bytes);
        var conn = TenantMap.ConnectionOf(FilesHarness.TenantA);
        IStagedUploads staged = h.Uploads;

        var (_, notYet) = await staged.OpenStagedUploadAsync(FilesHarness.TenantA, conn, FilesHarness.Alice, id, default);
        Assert.Equal("upload_not_finished", FilesHarness.Error(notYet!));

        var done = FilesHarness.Json(await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "staged" }), default));
        Assert.Equal(id, done.GetProperty("staged_id").GetGuid());
        Assert.Equal(1, h.FilesOnDisk()); // staged bytes wait for request_start

        var (_, bobs) = await staged.OpenStagedUploadAsync(FilesHarness.TenantA, conn, FilesHarness.Bob, id, default);
        Assert.Equal(404, bobs!.Status);
        var (_, otherOrg) = await staged.OpenStagedUploadAsync(FilesHarness.TenantB, TenantMap.ConnectionOf(FilesHarness.TenantB), FilesHarness.Alice, id, default);
        Assert.Equal(404, otherOrg!.Status);

        var (upload, error) = await staged.OpenStagedUploadAsync(FilesHarness.TenantA, conn, FilesHarness.Alice, id, default);
        Assert.Null(error);
        Assert.Equal(("invoice.pdf", 64L), (upload!.FileName, upload.SizeBytes));
        await using (var stream = await upload.OpenAsync(default))
        {
            using var copy = new MemoryStream();
            await stream.CopyToAsync(copy);
            Assert.Equal(bytes, copy.ToArray());
        }

        Assert.True(await staged.MarkStagedUploadUsedAsync(FilesHarness.TenantA, conn, id, "request_start", default));
        Assert.False(await staged.MarkStagedUploadUsedAsync(FilesHarness.TenantA, conn, id, "request_start", default));
        var (_, used) = await staged.OpenStagedUploadAsync(FilesHarness.TenantA, conn, FilesHarness.Alice, id, default);
        Assert.Equal("upload_used", FilesHarness.Error(used!));
    }

    [Fact]
    public async Task Cancel_removes_the_bytes_and_closes_the_url()
    {
        using var h = new FilesHarness();
        var (id, token, _) = await h.StartAsync(10);
        await h.PutAsync(token, FilesHarness.Bytes(10));
        Assert.Equal(1, h.FilesOnDisk());

        var cancelled = await h.Uploads.CancelAsync(h.Caller(), id, default);
        Assert.True(FilesHarness.Json(cancelled).GetProperty("cancelled").GetBoolean());
        Assert.Equal(0, h.FilesOnDisk());
        Assert.Equal(UploadStates.Cancelled, h.Store.Peek(TenantMap.ConnectionOf(FilesHarness.TenantA), id)!.State);
        Assert.Equal(200, (await h.Uploads.CancelAsync(h.Caller(), id, default)).Status); // again: same answer
        Assert.Equal("upload_cancelled", FilesHarness.Error(await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository" }), default)));
    }

    [Fact]
    public async Task Expired_uploads_are_refused_and_swept()
    {
        using var h = new FilesHarness();
        var (id, token, _) = await h.StartAsync(10);
        var (_, token2, _) = await h.StartAsync(10);
        await h.PutAsync(token2, FilesHarness.Bytes(10));
        Assert.Equal(1, h.FilesOnDisk());

        h.Clock.Advance(TimeSpan.FromMinutes(61));
        var status = FilesHarness.Json(await h.Uploads.StatusAsync(h.Caller(), id, default));
        Assert.Equal("expired", status.GetProperty("state").GetString());
        Assert.Equal("upload_expired", FilesHarness.Error(await h.Uploads.FinishAsync(h.Caller(), id, Finish(new { kind = "repository" }), default)));

        var swept = await h.Uploads.SweepAsync(FilesHarness.TenantA, TenantMap.ConnectionOf(FilesHarness.TenantA), 100, default);
        Assert.Equal(2, swept);
        Assert.Equal(0, h.FilesOnDisk());
        Assert.NotNull(h.Store.Peek(TenantMap.ConnectionOf(FilesHarness.TenantA), id)!.BytesRemovedAtUtc);
        _ = token;
    }

    [Fact]
    public void The_metered_stream_stops_at_the_first_byte_over_the_limit()
    {
        using var metered = new MeteredReadStream(new MemoryStream(FilesHarness.Bytes(11)), 10, hash: true);
        Assert.Throws<UploadTooLargeException>(() => metered.CopyTo(Stream.Null));

        using var exact = new MeteredReadStream(new MemoryStream(FilesHarness.Bytes(10)), 10, hash: true);
        exact.CopyTo(Stream.Null);
        Assert.Equal(10, exact.BytesRead);
        Assert.Equal(FilesHarness.Sha(FilesHarness.Bytes(10)), exact.Sha256Hex());
    }
}

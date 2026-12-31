using System.Text.Json.Nodes;

namespace SaaSApp.Workflow.Infrastructure.Services;

/// <summary>One row of "Which emails to pick up?" on the Gmail / Outlook step.</summary>
/// <param name="Op"><c>contains</c>, <c>not_contains</c>, <c>is</c>, <c>starts</c>, <c>ends</c>, <c>is_not</c> (attachment type) or <c>about</c> (AI).</param>
public sealed record EmailFilterCondition(string Id, string Field, string Op, string Value);

/// <summary>
/// The step's conditions and the AI categories. Empty = every email is picked up. <paramref name="Custom"/>: the step's
/// own categories (id <c>custom:…</c>), tuned like WatchFox's custom types. <paramref name="SkipJunk"/>: junk emails are not
/// picked up (<see cref="EmailFilterRules.JunkReason"/>).
/// </summary>
public sealed record EmailFilter(
    bool MatchAll,
    IReadOnlyList<EmailFilterCondition> Conditions,
    IReadOnlyList<string> Categories,
    IReadOnlyDictionary<string, EmailCategorySpec>? Custom = null,
    bool SkipJunk = false)
{
    public bool IsEmpty => Conditions.Count == 0 && Categories.Count == 0 && !SkipJunk;

    /// <summary>
    /// Junk is asked only without categories: an email of a chosen category is wanted, and any other email is already skipped.
    /// </summary>
    public bool ChecksJunk => SkipJunk && Categories.Count == 0;
}

/// <summary>One category: the yes/no question asked to Laya, the score from which it counts, and exclusion questions.</summary>
public sealed record EmailCategorySpec(string Label, string Question, double Threshold, IReadOnlyList<(string Question, double Threshold)> Excludes);

/// <summary>What the rules look at in one email. <paramref name="Body"/> is plain text.</summary>
public sealed record EmailFacts(string? From, string? To, string? Subject, string? Body, IReadOnlyList<string> AttachmentNames);

/// <summary>One yes/no question for Laya. <paramref name="SubjectOnly"/>: asked about the subject alone, else the whole email.</summary>
public sealed record LayaQuestion(string Id, string Text, bool SubjectOnly);

/// <summary>Whether the email is picked up, why, and the category it matched (if categories are set).</summary>
public sealed record EmailFilterDecision(bool PickUp, string Reason, string? Category);

/// <summary>
/// The email filter of the Gmail / Outlook step, with no I/O. Word conditions are checked here; "is about" conditions and
/// categories become Laya questions (one call for all of them) and are decided from the scores.
/// </summary>
public static class EmailFilterRules
{
    public const string OpAbout = "about";

    /// <summary>Above this a Laya "is about" condition counts as true.</summary>
    public const double AboutThreshold = 0.5;

    /// <summary>Id prefix of the step's own categories.</summary>
    public const string CustomPrefix = "custom:";

    /// <summary>Threshold of a custom category that is not tuned yet (or whose tuning failed).</summary>
    public const double UntunedThreshold = 0.5;

    // Questions and thresholds tuned on real emails by WatchFox (Watchfax/watchfox/presets.py).
    private static readonly Dictionary<string, EmailCategorySpec> Presets = new(StringComparer.OrdinalIgnoreCase)
    {
        ["invoice"] = new EmailCategorySpec("Invoice",
            "Is the sender sending us invoices: A bill or invoice asking for payment?", 0.556, []),
        ["enquiry"] = new EmailCategorySpec("Enquiry",
            "Is the sender asking us to give a quote or price for work, for example from attached specifications, drawings or a survey?", 0.38,
            [("Is this email an unsolicited marketing message, newsletter, advertisement or automated notification?", 0.5),
             ("Is this an invoice, bill, receipt or payment notice?", 0.6),
             ("Is the sender trying to sell us something or promote their own services?", 0.6)]),
        ["purchase_order"] = new EmailCategorySpec("Purchase order",
            "Would an employee file this email under 'Purchase orders' (An order placed for goods or services)?", 0.611,
            [("Is this a reminder, confirmation, statement or notice about something that already happened?", 0.5),
             ("Is this a meeting invitation, calendar item or scheduling message?", 0.4),
             ("Is this an invoice, bill, receipt or payment notice?", 0.6)]),
        ["support"] = new EmailCategorySpec("Support",
            "Does the sender write about someone reporting a problem or asking for help with something they already use, and is it the reason for the email?", 0.53,
            [("Is the sender asking for a refund, replacement, compensation or credit?", 0.4),
             ("Is the sender asking us to give a quote or price?", 0.4),
             ("Is this an invoice, bill, receipt or payment notice?", 0.4)]),
        ["claim"] = new EmailCategorySpec("Claim",
            "Is this email about: Someone claiming a refund, a replacement, compensation or a warranty repair?", 0.274,
            [("Is this email an unsolicited marketing message, newsletter, advertisement or automated notification?", 0.4)]),
        ["job_application"] = new EmailCategorySpec("Job application",
            "Is this email about: A resume or application for a job?", 0.609, []),
    };

    // "Skip junk emails": WatchFox's exclusion questions and thresholds (presets.py, tuner.py), with the reason shown for each.
    private static readonly (string Question, double Threshold, string Reason)[] Junk =
    [
        ("Is this email an unsolicited marketing message, newsletter, advertisement or automated notification?", 0.5, "marketing, newsletter or notification"),
        ("Is the sender trying to sell us something or promote their own services?", 0.6, "someone selling to us"),
        ("Is this an automatic reply, delivery failure or system message?", 0.6, "automatic reply or system message"),
    ];

    // Bills are often sent by a system, so an email that looks like one is never junk.
    private const string BillQuestion = "Is this an invoice, bill, receipt or payment notice?";
    private const double BillThreshold = 0.6;
    private const string BillId = "junk:bill";

    private static readonly Dictionary<string, string[]> AttachTypeExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ["PDF"] = [".pdf"],
        ["Image"] = [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff", ".webp", ".heic"],
        ["Excel"] = [".xls", ".xlsx", ".xlsm", ".csv"],
        ["Word"] = [".doc", ".docx", ".rtf"],
    };

    /// <summary>The filter saved on the workflow's Gmail / Outlook step, or an empty filter.</summary>
    public static EmailFilter Read(string? workflowJson)
    {
        var empty = new EmailFilter(true, [], []);
        if (string.IsNullOrWhiteSpace(workflowJson))
            return empty;

        JsonNode? root;
        try
        {
            root = JsonNode.Parse(workflowJson);
        }
        catch (System.Text.Json.JsonException)
        {
            return empty;
        }

        if (Get(root, "blocks") is not JsonArray blocks)
            return empty;

        JsonObject? settings = null;
        foreach (var block in blocks.OfType<JsonObject>())
        {
            if (Get(block, "settings") is not JsonObject s)
                continue;
            if (Get(s, "emailConditions") is JsonArray || Get(s, "emailCategories") is JsonArray || Get(s, "emailCustomCategories") is JsonArray
                || Flag(s, "skipJunkEmails"))
            {
                settings = s;
                break;
            }
        }
        if (settings == null)
            return empty;

        var conditions = new List<EmailFilterCondition>();
        if (Get(settings, "emailConditions") is JsonArray rows)
        {
            foreach (var row in rows.OfType<JsonObject>())
            {
                var field = Text(row, "field");
                var op = Text(row, "op");
                var value = Text(row, "value").Trim();
                if (field.Length == 0 || op.Length == 0 || value.Length == 0)
                    continue;
                conditions.Add(new EmailFilterCondition(
                    Text(row, "id") is { Length: > 0 } id ? id : $"c{conditions.Count + 1}", field, op, value));
            }
        }

        var custom = ReadCustom(settings);
        var categories = new List<string>();
        if (Get(settings, "emailCategories") is JsonArray cats)
        {
            foreach (var c in cats)
            {
                var id = c?.GetValueKind() == System.Text.Json.JsonValueKind.String ? c.GetValue<string>().Trim() : null;
                if (!string.IsNullOrEmpty(id) && (Presets.ContainsKey(id) || custom.ContainsKey(id))
                    && !categories.Contains(id, StringComparer.OrdinalIgnoreCase))
                    categories.Add(id);
            }
        }

        // "All conditions" unless the step says "any".
        var matchAll = !string.Equals(Text(settings, "emailMatchMode").Trim(), "any", StringComparison.OrdinalIgnoreCase);
        return new EmailFilter(matchAll, conditions, categories, custom, Flag(settings, "skipJunkEmails"));
    }

    /// <summary>
    /// The step's own categories: <c>{ id: "custom:…", label, description, question?, threshold?, excludes?: [{question, threshold}] }</c>.
    /// Without a tuned question (tuning not finished or failed) it asks whether the email is about the description.
    /// </summary>
    private static Dictionary<string, EmailCategorySpec> ReadCustom(JsonObject settings)
    {
        var list = new Dictionary<string, EmailCategorySpec>(StringComparer.OrdinalIgnoreCase);
        if (Get(settings, "emailCustomCategories") is not JsonArray rows)
            return list;
        foreach (var row in rows.OfType<JsonObject>())
        {
            var id = Text(row, "id").Trim();
            var label = Text(row, "label").Trim();
            if (!id.StartsWith(CustomPrefix, StringComparison.OrdinalIgnoreCase) || label.Length == 0 || list.ContainsKey(id))
                continue;
            var description = Text(row, "description").Trim();
            var question = Text(row, "question").Trim();
            var threshold = Number(row, "threshold");
            var excludes = new List<(string, double)>();
            if (question.Length > 0 && Get(row, "excludes") is JsonArray xs)
            {
                foreach (var x in xs.OfType<JsonObject>())
                {
                    var q = Text(x, "question").Trim();
                    if (q.Length > 0)
                        excludes.Add((q, Number(x, "threshold") ?? 0.5));
                }
            }
            list[id] = question.Length > 0
                ? new EmailCategorySpec(label, question, threshold ?? UntunedThreshold, excludes)
                : new EmailCategorySpec(label, $"Is this email about: {(description.Length > 0 ? description : label).TrimEnd('.', '?')}?", UntunedThreshold, []);
        }
        return list;
    }

    /// <summary>
    /// Word conditions decide alone where they can: with All, one false condition rejects; with Any, one true condition
    /// accepts. A Subject / Body "contains" that the words do not match is asked to Laya by meaning, like "is about".
    /// Returns the conditions' result, or null when Laya is still needed.
    /// </summary>
    public static bool? WordResult(EmailFilter filter, EmailFacts facts)
    {
        if (filter.Conditions.Count == 0)
            return true;

        var results = filter.Conditions.Select(c => WordOutcome(c, facts)).ToList();
        if (filter.MatchAll)
        {
            if (results.Any(r => r == false))
                return false;
            return results.All(r => r == true) ? true : null;
        }

        if (results.Any(r => r == true))
            return true;
        return results.All(r => r == false) ? false : null;
    }

    /// <summary>
    /// Laya questions still needed: the AI conditions (unless the words already decided) and every category. With
    /// <paramref name="facts"/>, a Subject / Body "contains" the words did not match is asked by meaning too.
    /// </summary>
    public static IReadOnlyList<LayaQuestion> Questions(EmailFilter filter, bool? wordResult, EmailFacts? facts = null)
    {
        var list = new List<LayaQuestion>();
        if (wordResult == null)
        {
            foreach (var c in filter.Conditions)
            {
                var ask = facts == null ? IsAi(c) : WordOutcome(c, facts) == null;
                if (!ask)
                    continue;
                var subjectOnly = string.Equals(c.Field, "subject", StringComparison.OrdinalIgnoreCase);
                var part = subjectOnly ? "subject" : "email";
                list.Add(new LayaQuestion($"cond:{c.Id}", $"Is the {part} about: {c.Value}?", subjectOnly));
            }
        }

        foreach (var id in filter.Categories)
        {
            var preset = Spec(filter, id);
            list.Add(new LayaQuestion($"cat:{id}", preset.Question, false));
            for (var i = 0; i < preset.Excludes.Count; i++)
                list.Add(new LayaQuestion($"cat:{id}:x{i}", preset.Excludes[i].Question, false));
        }
        return list;
    }

    /// <summary>The final decision from the word result and Laya's scores (question id → probability of yes).</summary>
    public static EmailFilterDecision Decide(
        EmailFilter filter, bool? wordResult, IReadOnlyDictionary<string, double> scores, EmailFacts? facts = null)
    {
        var conditionsPass = wordResult ?? AiConditionsPass(filter, scores, facts);
        if (!conditionsPass)
            return new EmailFilterDecision(false, "the email does not match the step's conditions", null);

        if (filter.Categories.Count == 0)
            return new EmailFilterDecision(true, "the email matches the step's conditions", null);

        string? best = null;
        var bestScore = 0.0;
        foreach (var id in filter.Categories)
        {
            var preset = Spec(filter, id);
            var score = Score(scores, $"cat:{id}");
            if (score < preset.Threshold)
                continue;
            var excluded = preset.Excludes.Where((x, i) => Score(scores, $"cat:{id}:x{i}") >= x.Threshold).Any();
            if (excluded || score <= bestScore)
                continue;
            best = id;
            bestScore = score;
        }

        if (best == null)
        {
            var names = string.Join(", ", filter.Categories.Select(c => Spec(filter, c).Label));
            return new EmailFilterDecision(false, $"the email is not one of the chosen categories ({names})", null);
        }

        var label = Spec(filter, best).Label;
        return new EmailFilterDecision(true, $"category {label} ({bestScore:0.00})", label);
    }

    /// <summary>The questions of the junk check, asked about the whole email.</summary>
    public static IReadOnlyList<LayaQuestion> JunkQuestions() =>
        [.. Junk.Select((q, i) => new LayaQuestion($"junk:{i}", q.Question, false)), new LayaQuestion(BillId, BillQuestion, false)];

    /// <summary>Why the email is junk, or null when it is not. A question without a score never makes an email junk.</summary>
    public static string? JunkReason(IReadOnlyDictionary<string, double> scores)
    {
        if (Score(scores, BillId) >= BillThreshold)
            return null;
        for (var i = 0; i < Junk.Length; i++)
        {
            if (Score(scores, $"junk:{i}") >= Junk[i].Threshold)
                return $"junk email: {Junk[i].Reason}";
        }
        return null;
    }

    private static EmailCategorySpec Spec(EmailFilter filter, string id) =>
        filter.Custom != null && filter.Custom.TryGetValue(id, out var custom) ? custom : Presets[id];

    public static bool IsAi(EmailFilterCondition c) => string.Equals(c.Op, OpAbout, StringComparison.OrdinalIgnoreCase);

    /// <summary>A Subject / Body "contains": checked by words first, then by meaning (Laya) when the words miss.</summary>
    public static bool IsByMeaning(EmailFilterCondition c) =>
        string.Equals(c.Op, "contains", StringComparison.OrdinalIgnoreCase)
        && (string.Equals(c.Field, "subject", StringComparison.OrdinalIgnoreCase)
            || string.Equals(c.Field, "body", StringComparison.OrdinalIgnoreCase));

    /// <summary>True / false from the words, or null when Laya decides ("is about", or a "contains" the words missed).</summary>
    private static bool? WordOutcome(EmailFilterCondition c, EmailFacts facts)
    {
        if (IsAi(c))
            return null;
        var words = MatchesWords(c, facts);
        return words ? true : IsByMeaning(c) ? null : false;
    }

    public static bool MatchesWords(EmailFilterCondition c, EmailFacts facts)
    {
        var field = c.Field.ToLowerInvariant();
        if (field == "attach")
        {
            var has = HasAttachmentType(facts.AttachmentNames, c.Value);
            return string.Equals(c.Op, "is_not", StringComparison.OrdinalIgnoreCase) ? !has : has;
        }

        if (field == "attname")
        {
            var any = facts.AttachmentNames.Any(n => TextMatches(c.Op, n, c.Value));
            return string.Equals(c.Op, "not_contains", StringComparison.OrdinalIgnoreCase)
                ? facts.AttachmentNames.All(n => TextMatches(c.Op, n, c.Value))
                : any;
        }

        var text = field switch
        {
            "subject" => facts.Subject,
            "body" => facts.Body,
            "from" => facts.From,
            "to" => facts.To,
            _ => null,
        };
        return TextMatches(c.Op, text ?? string.Empty, c.Value);
    }

    private static bool AiConditionsPass(EmailFilter filter, IReadOnlyDictionary<string, double> scores, EmailFacts? facts)
    {
        // Without facts the word conditions did not decide: with All they were all true, with Any they were all false.
        var results = filter.Conditions
            .Select(c => (facts != null ? WordOutcome(c, facts) : IsAi(c) ? null : filter.MatchAll)
                ?? Score(scores, $"cond:{c.Id}") >= AboutThreshold)
            .ToList();
        return filter.MatchAll ? results.All(x => x) : results.Any(x => x);
    }

    private static bool TextMatches(string op, string text, string value)
    {
        var cmp = StringComparison.OrdinalIgnoreCase;
        var t = text.Trim();
        return op.ToLowerInvariant() switch
        {
            "contains" => t.Contains(value, cmp),
            "not_contains" => !t.Contains(value, cmp),
            "is" => string.Equals(t, value, cmp),
            "starts" => t.StartsWith(value, cmp),
            "ends" => t.EndsWith(value, cmp),
            _ => false,
        };
    }

    private static bool HasAttachmentType(IReadOnlyList<string> names, string type)
    {
        if (string.Equals(type, "Any file", StringComparison.OrdinalIgnoreCase))
            return names.Count > 0;
        return AttachTypeExtensions.TryGetValue(type, out var exts)
            && names.Any(n => exts.Contains(Path.GetExtension(n), StringComparer.OrdinalIgnoreCase));
    }

    private static double Score(IReadOnlyDictionary<string, double> scores, string id) =>
        scores.TryGetValue(id, out var s) ? s : 0;

    private static JsonNode? Get(JsonNode? node, string name)
    {
        if (node is not JsonObject obj)
            return null;
        foreach (var (key, value) in obj)
        {
            if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
                return value;
        }
        return null;
    }

    private static double? Number(JsonNode? node, string name) =>
        Get(node, name) is JsonValue v && v.GetValueKind() == System.Text.Json.JsonValueKind.Number && v.TryGetValue<double>(out var d)
            ? Math.Clamp(d, 0, 1)
            : null;

    private static bool Flag(JsonNode? node, string name) =>
        Get(node, name) is JsonValue v && v.GetValueKind() == System.Text.Json.JsonValueKind.True;

    private static string Text(JsonNode? node, string name) =>
        Get(node, name) is JsonValue v && v.GetValueKind() == System.Text.Json.JsonValueKind.String
            ? v.GetValue<string>()
            : string.Empty;
}

using SaaSApp.Repository.Application.Contracts;

namespace SaaSApp.Repository.Infrastructure.Retention;

/// <summary>
/// Checks a policy against the folder it belongs to and returns a normalised copy. Pure: no database.
/// The same rules the wizard shows; the API is the one that enforces them.
/// </summary>
internal static class RetentionPolicyValidator
{
    public const int MaxNameLength = 200;
    public const int MaxDays = 3650;
    public const int MaxConditions = 20;

    public static RetentionPolicyUpsertRequest Validate(RetentionPolicyUpsertRequest request, RepositoryDetailDto repository)
    {
        var errors = new List<string>();
        var name = (request.Name ?? string.Empty).Trim();
        if (name.Length == 0)
            errors.Add("Give the policy a name.");
        else if (name.Length > MaxNameLength)
            errors.Add($"The policy name can be at most {MaxNameLength} characters.");

        var unit = (request.DurationUnit ?? string.Empty).Trim().ToLowerInvariant();
        if (!RetentionDurationUnits.All.Contains(unit))
            errors.Add("The duration unit must be days, months or years.");
        else if (request.DurationValue < 1 || RetentionDurationUnits.ToDays(request.DurationValue, unit) > MaxDays)
            errors.Add($"The duration must be at least 1 day and at most {MaxDays} days.");

        var action = (request.Action ?? string.Empty).Trim().ToLowerInvariant();
        if (!RetentionActions.All.Contains(action))
            errors.Add("Choose an action: no_action, archive, soft_delete or permanent_delete.");

        var match = (request.MatchType ?? string.Empty).Trim().ToLowerInvariant();
        if (match is not (RetentionMatchTypes.All or RetentionMatchTypes.Any))
            errors.Add("Conditions must match 'all' or 'any'.");

        var trigger = (request.TriggerSource ?? string.Empty).Trim();
        if (!IsValidTrigger(trigger, repository))
            errors.Add("Choose a trigger date: the upload date, the last activity date, or one of this folder's date fields.");

        var conditions = new List<RetentionConditionDto>();
        var raw = request.Conditions ?? Array.Empty<RetentionConditionDto>();
        if (raw.Count > MaxConditions)
            errors.Add($"A policy can have at most {MaxConditions} conditions.");
        foreach (var (condition, index) in raw.Select((c, i) => (c, i + 1)))
        {
            var field = (condition?.Field ?? string.Empty).Trim();
            var op = (condition?.Op ?? string.Empty).Trim().ToLowerInvariant();
            var value = (condition?.Value ?? string.Empty).Trim();
            var dataType = ResolveConditionDataType(field, repository);
            if (dataType == null)
            {
                errors.Add($"Condition {index}: the field is not part of this folder.");
                continue;
            }

            var allowed = dataType == "text" ? RetentionOperators.Text : RetentionOperators.Ordered;
            if (!allowed.Contains(op))
                errors.Add($"Condition {index}: '{op}' cannot be used on this field.");
            if (value.Length == 0)
                errors.Add($"Condition {index}: enter a value.");
            else if (field == RetentionSourceKeys.Owner && !Guid.TryParse(value, out _))
                errors.Add($"Condition {index}: choose a user as the owner.");
            else if (dataType == "number" &&!decimal.TryParse(value, System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out _))
                errors.Add($"Condition {index}: enter a number.");
            else if (dataType == "date" && !DateOnly.TryParseExact(value, "yyyy-MM-dd", out _))
                errors.Add($"Condition {index}: enter a date as yyyy-MM-dd.");

            conditions.Add(new RetentionConditionDto(field, op, value));
        }

        if (errors.Count > 0)
            throw new RetentionValidationException(errors);

        // Permanent delete always needs approval; No Action never changes anything, so neither applies.
        var requireApproval = action switch
        {
            RetentionActions.PermanentDelete => true,
            RetentionActions.NoAction => false,
            _ => request.RequireApproval
        };
        var notifyOwner = action != RetentionActions.NoAction && request.NotifyOwner;

        return request with
        {
            Name = name,
            Description = string.IsNullOrWhiteSpace(request.Description) ? null : request.Description.Trim(),
            TriggerSource = trigger,
            DurationUnit = unit,
            Action = action,
            MatchType = match,
            Conditions = conditions,
            RequireApproval = requireApproval,
            NotifyOwner = notifyOwner
        };
    }

    public static bool IsValidTrigger(string trigger, RepositoryDetailDto repository)
    {
        if (trigger is RetentionSourceKeys.Uploaded or RetentionSourceKeys.LastActivity)
            return true;
        return RetentionSourceKeys.TryParseField(trigger, out var fieldId)
            && repository.Fields.Any(f => f.Id == fieldId && IsDateField(f));
    }

    /// <summary>text | number | date for a condition key, or null when the key is not usable in this folder.</summary>
    public static string? ResolveConditionDataType(string key, RepositoryDetailDto repository)
    {
        if (key is RetentionSourceKeys.Status or RetentionSourceKeys.Owner or RetentionSourceKeys.FileType)
            return "text";
        if (!RetentionSourceKeys.TryParseField(key, out var fieldId))
            return null;
        var field = repository.Fields.FirstOrDefault(f => f.Id == fieldId);
        return field == null ? null : DataTypeOf(field);
    }

    public static bool IsDateField(RepositoryFieldDto field) => DataTypeOf(field) == "date";

    public static string DataTypeOf(RepositoryFieldDto field) =>
        (field.DataType ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "date" or "datetime" => "date",
            "number" or "decimal" or "amount" or "currency_amount" or "int" or "integer" => "number",
            _ => "text"
        };

    /// <summary>Guesses whether a date field is an effective or an expiry/due date from its name.</summary>
    public static string? SuggestRole(string fieldName)
    {
        var n = fieldName.ToLowerInvariant();
        if (n.Contains("expir") || n.Contains("due") || n.Contains("end date") || n.Contains("valid to") || n.Contains("valid until"))
            return "expiry";
        if (n.Contains("effective") || n.Contains("start") || n.Contains("valid from") || n.Contains("issue"))
            return "effective";
        return null;
    }
}

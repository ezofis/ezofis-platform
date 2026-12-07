using System.Globalization;
using System.Text;

namespace SaaSApp.Workflow.Application.Forms.Design;

/// <summary>A formula token as the form builder stores it. Type: FIELD, NUMBER or OPERATOR (others come from the app and are not computed here).</summary>
public sealed record FormulaPart(string Type, string Value);

public static class FormFormula
{
    private const string Operators = "+-*/()";

    /// <summary>Parses <c>{Quantity} * ({Price} + 1)</c>; <paramref name="fieldId"/> turns a name in braces into a field id.</summary>
    public static List<FormulaPart> Parse(string formula, Func<string, string> fieldId)
    {
        var parts = new List<FormulaPart>();
        for (var i = 0; i < formula.Length; i++)
        {
            var c = formula[i];
            if (char.IsWhiteSpace(c))
                continue;
            if (c == '{')
            {
                var end = formula.IndexOf('}', i);
                if (end < 0)
                    throw FormDesignException.Invalid("The formula has a { without a }.");
                parts.Add(new FormulaPart("FIELD", fieldId(formula[(i + 1)..end].Trim())));
                i = end;
            }
            else if (Operators.Contains(c))
            {
                parts.Add(new FormulaPart("OPERATOR", c.ToString()));
            }
            else if (char.IsDigit(c) || c == '.')
            {
                var number = new StringBuilder();
                while (i < formula.Length && (char.IsDigit(formula[i]) || formula[i] == '.'))
                    number.Append(formula[i++]);
                i--;
                parts.Add(new FormulaPart("NUMBER", number.ToString()));
            }
            else
            {
                throw FormDesignException.Invalid($"The formula may use field names in braces, numbers, + - * / and brackets; \"{c}\" is not allowed.");
            }
        }

        // Structure check: evaluating with every field set to 1 must work.
        if (parts.Count == 0 || !TryEvaluate(parts, _ => 1m, out _, allowDivideByZero: true))
            throw FormDesignException.Invalid("The formula is not complete: check operators and brackets.");
        return parts;
    }

    public static string Format(IEnumerable<FormulaPart> parts, Func<string, string> fieldName) =>
        string.Join(" ", parts.Select(p => p.Type == "FIELD" ? "{" + fieldName(p.Value) + "}" : p.Value));

    /// <summary>False when the formula cannot be computed (unsupported token, missing value, divide by zero, bad structure).</summary>
    public static bool TryEvaluate(IReadOnlyList<FormulaPart> parts, Func<string, decimal?> value, out decimal result, bool allowDivideByZero = false)
    {
        var position = 0;
        var ok = true;

        decimal Expression()
        {
            var left = Term();
            while (Peek() is "+" or "-")
                left = parts[position++].Value == "+" ? left + Term() : left - Term();
            return left;
        }

        decimal Term()
        {
            var left = Factor();
            while (Peek() is "*" or "/")
            {
                var op = parts[position++].Value;
                var right = Factor();
                if (op == "*")
                    left *= right;
                else if (right != 0)
                    left /= right;
                else if (!allowDivideByZero)
                    ok = false;
            }

            return left;
        }

        decimal Factor()
        {
            if (position >= parts.Count)
            {
                ok = false;
                return 0;
            }

            var part = parts[position++];
            if (part.Type == "NUMBER" && decimal.TryParse(part.Value, NumberStyles.Number, CultureInfo.InvariantCulture, out var n))
                return n;
            if (part.Type == "FIELD" && value(part.Value) is { } v)
                return v;
            if (part is { Type: "OPERATOR", Value: "-" })
                return -Factor();
            if (part is { Type: "OPERATOR", Value: "(" })
            {
                var inner = Expression();
                if (Peek() == ")")
                    position++;
                else
                    ok = false;
                return inner;
            }

            ok = false;
            return 0;
        }

        string? Peek() => position < parts.Count && parts[position].Type == "OPERATOR" ? parts[position].Value : null;

        try
        {
            result = Expression();
        }
        catch (OverflowException)
        {
            result = 0;
            return false;
        }

        return ok && position == parts.Count;
    }
}

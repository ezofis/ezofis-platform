using SaaSApp.Workflow.Infrastructure.Services;

namespace SaaSApp.Workflow.Infrastructure.Tests;

public class EmailFilterRulesTests
{
    private static readonly EmailFacts Invoice = new(
        "billing@vendor.example.com", "ap@example.com", "Invoice 2291", "Please find attached invoice 2291 for $2,450.", ["INV-2291.pdf"]);

    private static string Json(string settings) =>
        "{\"blocks\":[{\"type\":\"START\",\"settings\":{}},{\"type\":\"GMAIL\",\"settings\":{" + settings + "}}]}";

    private static EmailFilterCondition Cond(string field, string op, string value, string id = "c1") => new(id, field, op, value);

    [Fact]
    public void Read_returns_empty_when_nothing_is_saved()
    {
        Assert.True(EmailFilterRules.Read(null).IsEmpty);
        Assert.True(EmailFilterRules.Read("not json").IsEmpty);
        Assert.True(EmailFilterRules.Read(Json("\"mailInitiate\":{}")).IsEmpty);
    }

    [Fact]
    public void Read_takes_conditions_known_categories_and_the_match_mode()
    {
        var filter = EmailFilterRules.Read(Json("""
            "emailMatchMode":"any",
            "emailConditions":[{"id":"a","field":"subject","op":"about","value":"a request"},{"id":"b","field":"from","op":"contains","value":""}],
            "emailCategories":["invoice","invoice","unknown","enquiry"]
            """));

        Assert.False(filter.MatchAll); // "any": one condition is enough
        Assert.True(EmailFilterRules.Read(Json("\"emailConditions\":[]")).MatchAll); // no mode saved: all
        var only = Assert.Single(filter.Conditions); // the empty value is dropped
        Assert.Equal("about", only.Op);
        Assert.Equal(["invoice", "enquiry"], filter.Categories);
    }

    [Theory]
    [InlineData("subject", "contains", "invoice", true)]
    [InlineData("subject", "not_contains", "invoice", false)]
    [InlineData("subject", "is", "invoice 2291", true)]
    [InlineData("subject", "starts", "Inv", true)]
    [InlineData("subject", "ends", "2290", false)]
    [InlineData("from", "contains", "@vendor.example.com", true)]
    [InlineData("to", "is", "ap@example.com", true)]
    [InlineData("body", "contains", "$2,450", true)]
    [InlineData("attach", "is", "PDF", true)]
    [InlineData("attach", "is", "Excel", false)]
    [InlineData("attach", "is_not", "Excel", true)]
    [InlineData("attname", "contains", "INV-", true)]
    public void Word_conditions_match_case_insensitively(string field, string op, string value, bool expected)
    {
        Assert.Equal(expected, EmailFilterRules.MatchesWords(Cond(field, op, value), Invoice));
    }

    [Fact]
    public void All_mode_rejects_on_a_failed_word_condition_without_asking_laya()
    {
        var filter = new EmailFilter(true, [Cond("from", "contains", "@gmail.com"), Cond("subject", "about", "payment", "c2")], ["invoice"]);
        var words = EmailFilterRules.WordResult(filter, Invoice);

        Assert.False(words);
        var decision = EmailFilterRules.Decide(filter, words, new Dictionary<string, double>());
        Assert.False(decision.PickUp);
    }

    [Fact]
    public void Any_mode_accepts_on_a_true_word_condition_and_asks_only_categories()
    {
        var filter = new EmailFilter(false, [Cond("subject", "contains", "invoice"), Cond("subject", "about", "a complaint", "c2")], ["invoice"]);
        var words = EmailFilterRules.WordResult(filter, Invoice);
        var questions = EmailFilterRules.Questions(filter, words);

        Assert.True(words);
        Assert.DoesNotContain(questions, q => q.Id.StartsWith("cond:"));
        Assert.Contains(questions, q => q.Id == "cat:invoice");
    }

    [Fact]
    public void About_conditions_on_the_subject_read_the_subject_alone()
    {
        var filter = new EmailFilter(true, [Cond("subject", "about", "a request"), Cond("body", "about", "pricing", "c2")], []);
        var questions = EmailFilterRules.Questions(filter, EmailFilterRules.WordResult(filter, Invoice));

        Assert.True(questions.Single(q => q.Id == "cond:c1").SubjectOnly);
        Assert.False(questions.Single(q => q.Id == "cond:c2").SubjectOnly);
    }

    [Fact]
    public void Subject_contains_missed_by_the_words_is_asked_by_meaning()
    {
        var filter = new EmailFilter(true, [Cond("subject", "contains", "payment request"), Cond("from", "contains", "@vendor")], []);
        var words = EmailFilterRules.WordResult(filter, Invoice);
        var question = Assert.Single(EmailFilterRules.Questions(filter, words, Invoice));

        Assert.Null(words);
        Assert.Equal("cond:c1", question.Id);
        Assert.True(question.SubjectOnly);
        Assert.True(EmailFilterRules.Decide(filter, words, new Dictionary<string, double> { ["cond:c1"] = 0.7 }, Invoice).PickUp);
        Assert.False(EmailFilterRules.Decide(filter, words, new Dictionary<string, double> { ["cond:c1"] = 0.2 }, Invoice).PickUp);
        // Decide not reachable (no scores): the plain word check decides.
        Assert.False(EmailFilterRules.Decide(filter, words, new Dictionary<string, double>(), Invoice).PickUp);
    }

    [Fact]
    public void Contains_matched_by_the_words_needs_no_ai_and_from_never_asks_ai()
    {
        var matched = new EmailFilter(true, [Cond("body", "contains", "attached invoice")], []);
        Assert.True(EmailFilterRules.WordResult(matched, Invoice));

        var from = new EmailFilter(true, [Cond("from", "contains", "@gmail.com")], []);
        Assert.False(EmailFilterRules.WordResult(from, Invoice));
    }

    [Fact]
    public void Any_mode_uses_the_meaning_when_no_word_condition_matched()
    {
        var filter = new EmailFilter(false, [Cond("from", "contains", "@gmail.com"), Cond("body", "contains", "bill for payment", "c2")], []);
        var words = EmailFilterRules.WordResult(filter, Invoice);

        Assert.Null(words);
        Assert.True(EmailFilterRules.Decide(filter, words, new Dictionary<string, double> { ["cond:c2"] = 0.8 }, Invoice).PickUp);
        Assert.False(EmailFilterRules.Decide(filter, words, new Dictionary<string, double> { ["cond:c2"] = 0.1 }, Invoice).PickUp);
    }

    [Fact]
    public void About_condition_uses_the_score()
    {
        var filter = new EmailFilter(true, [Cond("subject", "about", "a request")], []);

        Assert.True(EmailFilterRules.Decide(filter, null, new Dictionary<string, double> { ["cond:c1"] = 0.63 }).PickUp);
        Assert.False(EmailFilterRules.Decide(filter, null, new Dictionary<string, double> { ["cond:c1"] = 0.2 }).PickUp);
    }

    [Fact]
    public void Categories_pick_the_best_match_over_its_threshold()
    {
        var filter = new EmailFilter(true, [], ["invoice", "enquiry"]);
        var decision = EmailFilterRules.Decide(filter, true, new Dictionary<string, double>
        {
            ["cat:invoice"] = 0.67,
            ["cat:enquiry"] = 0.28,
        });

        Assert.True(decision.PickUp);
        Assert.Equal("Invoice", decision.Category);
    }

    [Fact]
    public void Category_below_threshold_or_excluded_is_skipped()
    {
        var filter = new EmailFilter(true, [], ["enquiry"]);

        Assert.False(EmailFilterRules.Decide(filter, true, new Dictionary<string, double> { ["cat:enquiry"] = 0.2 }).PickUp);
        // A newsletter that reads like an enquiry: the marketing exclude question wins.
        Assert.False(EmailFilterRules.Decide(filter, true, new Dictionary<string, double>
        {
            ["cat:enquiry"] = 0.7,
            ["cat:enquiry:x0"] = 0.9,
        }).PickUp);
    }

    [Fact]
    public void Conditions_and_categories_must_both_pass()
    {
        var filter = new EmailFilter(true, [Cond("subject", "about", "payment")], ["invoice"]);
        var scores = new Dictionary<string, double> { ["cond:c1"] = 0.1, ["cat:invoice"] = 0.9 };

        Assert.False(EmailFilterRules.Decide(filter, null, scores).PickUp);
    }

    [Fact]
    public void Custom_category_uses_its_tuned_question_threshold_and_excludes()
    {
        var filter = EmailFilterRules.Read(Json("""
            "emailCategories":["custom:delay","custom:other"],
            "emailCustomCategories":[{"id":"custom:delay","label":"Delivery delay","description":"A customer says the order has not arrived.",
              "question":"Is the customer saying an order has not arrived?","threshold":0.42,
              "excludes":[{"question":"Is this an automatic reply?","threshold":0.6}]}]
            """));

        Assert.Equal(["custom:delay"], filter.Categories); // "custom:other" has no definition
        var questions = EmailFilterRules.Questions(filter, true);
        Assert.Equal("Is the customer saying an order has not arrived?", questions.Single(q => q.Id == "cat:custom:delay").Text);
        Assert.Equal("Is this an automatic reply?", questions.Single(q => q.Id == "cat:custom:delay:x0").Text);

        var picked = EmailFilterRules.Decide(filter, true, new Dictionary<string, double> { ["cat:custom:delay"] = 0.45 });
        Assert.True(picked.PickUp);
        Assert.Equal("Delivery delay", picked.Category);
        Assert.False(EmailFilterRules.Decide(filter, true, new Dictionary<string, double> { ["cat:custom:delay"] = 0.4 }).PickUp);
        Assert.False(EmailFilterRules.Decide(filter, true, new Dictionary<string, double>
        {
            ["cat:custom:delay"] = 0.9,
            ["cat:custom:delay:x0"] = 0.7,
        }).PickUp);
    }

    [Fact]
    public void Custom_category_not_tuned_yet_asks_about_its_description_at_half()
    {
        var filter = EmailFilterRules.Read(Json("""
            "emailCategories":["custom:delay"],
            "emailCustomCategories":[{"id":"custom:delay","label":"Delivery delay","description":"A customer says the order has not arrived."}]
            """));

        var question = Assert.Single(EmailFilterRules.Questions(filter, true));
        Assert.Equal("Is this email about: A customer says the order has not arrived?", question.Text);
        Assert.True(EmailFilterRules.Decide(filter, true, new Dictionary<string, double> { ["cat:custom:delay"] = 0.5 }).PickUp);
        Assert.False(EmailFilterRules.Decide(filter, true, new Dictionary<string, double> { ["cat:custom:delay"] = 0.49 }).PickUp);
    }
}

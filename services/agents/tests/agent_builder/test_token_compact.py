"""Lossless token savings: compact JSON for the output schema, the input and the tool results. The value is identical, only layout whitespace goes."""
import json

from app.agent_builder.definition import definition_from_dict
from app.agent_builder.runner import tool_turn
from app.agent_builder.runner.prompt import build_system_prompt
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit

INPUTS = {"ticket": {"subject": "Hello", "body": "Please quote 3 doors."}}


async def test_compact_json_is_the_same_value_in_fewer_characters():
    from app.agent_builder.runner.prompt import compact_json
    v = {"a": [1, 2, {"b": "é, x: y"}], "c": None, "d": {"e": 1.5}}
    c = compact_json(v)
    assert json.loads(c) == v and json.loads(json.dumps(v, indent=2)) == v and len(c) < len(json.dumps(v, indent=2)) and ", " not in c.replace("é, x: y", "")


async def test_system_prompt_schema_and_input_and_tool_results_are_compact_but_equal():
    from app.agent_builder.runner.prompt import build_user_message
    d = definition_from_dict(definition())
    schema = {"type": "object", "properties": {"a": {"type": "string"}, "b": {"type": "array", "items": {"type": "integer"}}}, "required": ["a"]}
    sp = build_system_prompt(d, {}, {}, schema)
    block = sp.split("```json\n")[1].split("\n```")[0]
    assert json.loads(block) == schema and "\n" not in block and ": " not in block
    user, _ = build_user_message(d, {"x": {"y": [1, 2]}, "documents": {}}, {}, has_read_document=False)
    assert json.loads(user.split("## Input\n")[1]) == {"x": {"y": [1, 2]}}
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [tool_turn(("calculate", {"expression": "3 * 19.99", "rounding": {"places": 2}})), submit(GOOD)])
    await runner.run_version(vid, INPUTS)
    tool_msg = fake.requests[1].messages[-1]
    assert tool_msg["role"] == "tool" and ", " not in tool_msg["content"] and json.loads(tool_msg["content"])["result"] == "59.97"

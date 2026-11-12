import pytest

from app.agent_builder.resources.embedder import EmbeddingDimensionError, EmbeddingError, FakeEmbedder, RetryingEmbedder, build_embedder


async def test_fake_is_deterministic_normalised_and_similarity_aware():
    e = FakeEmbedder(dim=64)
    a, b, c = await e.embed(["clutch width limit", "clutch width limit", "invoice payment terms"])
    assert a == b and len(a) == 64
    assert abs(sum(x * x for x in a) - 1) < 1e-9
    near = await e.embed(["clutch width limits"])
    dot = lambda u, v: sum(x * y for x, y in zip(u, v))  # noqa: E731
    assert dot(a, near[0]) > dot(a, c)


class Flaky:
    model, dim = "m", 4

    def __init__(self, fail_times, dim_out=4):
        self.fail_times, self.calls, self.dim_out = fail_times, 0, dim_out

    async def embed(self, texts):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise RuntimeError("boom")
        return [[0.5] * self.dim_out for _ in texts]


async def _nosleep(_):
    return None


async def test_retry_then_success_and_batching():
    inner = Flaky(2)
    e = RetryingEmbedder(inner, batch_size=2, retries=3, sleep=_nosleep)
    out = await e.embed(["a", "b", "c"])
    assert len(out) == 3 and inner.calls == 4  # 2 failures + 2 batches


async def test_gives_up_after_retries():
    e = RetryingEmbedder(Flaky(99), retries=2, sleep=_nosleep)
    with pytest.raises(EmbeddingError, match="3 attempts"):
        await e.embed(["a"])


async def test_wrong_dimension_rejected_without_retry():
    inner = Flaky(0, dim_out=3)
    e = RetryingEmbedder(inner, sleep=_nosleep)
    with pytest.raises(EmbeddingDimensionError):
        await e.embed(["a"])
    assert inner.calls == 1


def test_build_embedder_kinds():
    assert build_embedder("none") is None
    assert build_embedder("fake").dim == 1536
    with pytest.raises(ValueError):
        build_embedder("bogus")

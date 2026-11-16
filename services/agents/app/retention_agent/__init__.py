"""Retention policy drafting agent: folder fields in, one or more draft retention policies out.

The LLM only fills a closed JSON shape (see `schemas.py`); every field key it uses is checked against the
keys the API sent, and nothing is saved here. The API validates, previews and returns the drafts; an admin
reviews them before anything is stored or turned on.
"""

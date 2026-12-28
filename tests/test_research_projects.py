import pytest

from tests.test_bookmark_user_scoped_access import _auth
from routers.deps.storage import _get_conversation_db


@pytest.mark.asyncio
async def test_project_keeps_only_owned_links_with_versioned_updates(client, auth_headers):
    start = await client.post('/api/conversations', headers=auth_headers, json={'message': 'A research question'})
    assert start.status_code == 201
    thread = start.json()['id']
    path = '/api/me/research-projects'
    data = {"name": "새 연구", "goal": "평가 조건", "entries": [{"kind": "history", "id": thread}]}
    created = await client.post(path, headers=auth_headers, json=data)
    assert created.status_code == 201, created.text
    project = created.json()
    assert project["revision"] == 1
    url = path + '/' + project['id']
    changed = await client.put(url + '?revision=1', headers=auth_headers, json={**data, 'questions': '비용은?'})
    assert changed.status_code == 200 and changed.json()['revision'] == 2
    assert (await client.put(url + '?revision=1', headers=auth_headers, json=data)).status_code == 409
    assert (await client.get(path, headers=auth_headers)).json()[0]['questions'] == '비용은?'
    assert (await client.post(path, headers=auth_headers, json={**data, 'entries': data['entries'] * 2})).status_code == 422
    assert (await client.post(path, headers=auth_headers, json={"name": "  "})).status_code == 422
    assert (await client.delete(url + '?revision=2', headers=auth_headers)).status_code == 200
    assert (await client.get('/api/conversations/' + thread, headers=auth_headers)).status_code == 200


@pytest.mark.asyncio
async def test_foreign_links_and_previous_accounts_are_not_included(client, auth_headers):
    alice = _auth('alice')
    bob = _auth('bob')
    path = '/api/me/research-projects'
    paper = await client.post('/api/bookmarks/from-paper', headers=alice, json={'title':'An owned paper'})
    assert paper.status_code == 200
    doc = {'name':'Private', 'entries':[{'kind':'saved','id':paper.json()['id']}]}
    first = await client.post(path, headers=alice, json=doc)
    assert first.status_code == 201
    assert (await client.post(path, headers=bob, json=doc)).status_code == 404
    assert (await client.get(path, headers=bob)).json() == []
    assert (await client.put(path + '/' + first.json()['id'] + '?revision=1', headers=bob, json={'name':'new'})).status_code == 404
    assert (await client.get(path)).status_code == 401
    assert _get_conversation_db().list_projects('alice', 'unrelated') == []
    _get_conversation_db().delete_by_username('alice')
    assert (await client.get(path, headers=alice)).json() == []

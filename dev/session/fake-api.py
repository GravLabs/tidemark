#!/usr/bin/env python3
"""Fake Anthropic API for TIDEMARK session tests. Standard library only.

Usage: fake-api.py --state <dir>

  <dir>/port     written once the server is listening: the port in use
  <dir>/api.log  one JSON line per request
  <dir>/tokens   optional file: the input_tokens to report (default 20000)
  <dir>/replies  optional JSON object overriding the scripted replies:
                 {"turn": "...", "summarize": "...", "fork": "..."}

Both control files are re-read on every request, so they can change while a
session runs. Requests are classified by their last user message: a message
containing "QUIZ-" is a fork, one asking for a "detailed" "summary" is the
compaction summary, anything else is a normal turn. Side requests with no
tools (session titles) are logged like the rest, with tools: 0.
"""
import argparse
import http.server
import itertools
import json
import os
import time

parser = argparse.ArgumentParser()
parser.add_argument('--state', required=True)
args = parser.parse_args()
STATE = args.state
os.makedirs(STATE, exist_ok=True)
LOG = os.path.join(STATE, 'api.log')
counter = itertools.count(1)

DEFAULT_REPLIES = {
    'turn': 'ack',
    'summarize': '<analysis>a</analysis><summary>SUMMARYMARK the work so far</summary>',
    'fork': 'forkreply',
    'findings': '{"findings": []}',
}

# Fork replies can be a plain string or an object keyed by the occurrence
# count of that marker ("1", "2", ...), with "default" as the fallback.
FORK_COUNTS = {}
after_count = 0
past_records = []


def pick_fork(value, key):
    if isinstance(value, dict):
        n = FORK_COUNTS.get(key, 0) + 1
        FORK_COUNTS[key] = n
        return value.get(str(n), value.get('default', ''))
    return value


import re


def asked_ids(text):
    # The probe ids a request asked about, in prompt order.
    return re.findall(r'^- (p\d+):', text, re.M)


def asked_grade_ids(text):
    # The item ids a grader request asked about.
    return re.findall(r'"id"\s*:\s*"(p\d+)"', text)


def filter_ids(reply, ids, key):
    # Keep only the entries whose id was asked; drop the rest.
    try:
        data = json.loads(reply)
    except ValueError:
        return reply
    items = data.get(key)
    if not isinstance(items, list):
        return reply
    data[key] = [it for it in items if it.get('id') in ids]
    return json.dumps(data)

def read_control(name):
    try:
        with open(os.path.join(STATE, name)) as f:
            return f.read().strip()
    except OSError:
        return None


def replies():
    raw = read_control('replies')
    if raw is None:
        return dict(DEFAULT_REPLIES)
    try:
        data = json.loads(raw)
    except ValueError:
        return dict(DEFAULT_REPLIES)
    out = dict(DEFAULT_REPLIES)
    for key, value in data.items():
        # Keep dicts and numbers as they are: a reply keyed by occurrence
        # count must stay a dict for pick_fork.
        out[key] = value
    return out


def user_texts(messages):
    out = []
    for m in messages:
        if m.get('role') != 'user':
            continue
        content = m.get('content')
        if isinstance(content, str):
            out.append(content)
        elif isinstance(content, list):
            for part in content:
                if isinstance(part, dict) and part.get('type') == 'text':
                    out.append(part.get('text', ''))
    return out


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send_json(404, {'type': 'error', 'error': {'type': 'not_found_error', 'message': 'x'}})

    def do_POST(self):
        length = int(self.headers.get('content-length', 0))
        raw = self.rfile.read(length) or b'{}'
        try:
            data = json.loads(raw)
        except ValueError:
            data = {}
        with open(LOG, 'a') as f:
            f.write(json.dumps({'i': 0, 'kind': 'raw', 'path': self.path, 'keys': sorted(data.keys())}) + '\n')
        try:
            self.handle_post(data)
        except Exception as e:
            with open(LOG, 'a') as f:
                f.write(json.dumps({'i': 0, 'kind': 'error', 'error': str(e)}) + '\n')

    def handle_post(self, data):
        global after_count
        if 'count_tokens' in self.path:
            tokens = read_control('tokens')
            try:
                reported = int(tokens) if tokens is not None else 20000
            except ValueError:
                reported = 20000
            return self.send_json(200, {'input_tokens': reported})
        if '/messages' not in self.path:
            return self.send_json(404, {})

        messages = data.get('messages', [])
        texts = user_texts(messages)
        all_text = json.dumps(messages)
        # The prompt is not always the last user message: the engine appends
        # reminder rows after it. Classify on every user message.
        joined = ' '.join(texts)
        if 'List the small findings' in joined:
            kind = 'findings'
        elif 'Grade each item' in joined:
            kind = 'grader'
        elif 'QUIZ-' in joined or 'restore map' in joined or 'not known' in joined:
            kind = 'fork'
        elif 'summary' in joined.lower() and 'detailed' in joined.lower():
            kind = 'summarize'
        else:
            kind = 'turn'
        all_replies = replies()
        hang = all_replies.get('hangMs')
        if kind == 'fork' and hang:
            time.sleep(float(hang) / 1000.0)

        if kind == 'summarize' and all_replies.get('failCompact'):
            return self.send_json(500, {'type': 'error', 'error': {'type': 'api_error', 'message': 'compaction failed'}})
        fork_tokens = None
        if kind == 'fork':
            # The stale check compares forks with forks, so the baseline and
            # the post-compaction quiz need different reported sizes; a second
            # compaction shrinks the conversation again.
            # The baseline quiz runs before this cycle's compaction, so it is
            # "Before" whenever no summarize has happened after the last map
            # fork; a later compaction makes every quiz fork "After".
            last_map = max((r['i'] for r in past_records if r.get('sub') == 'map'), default=0)
            phase = 'After' if any(r['kind'] == 'summarize' and r['i'] > last_map for r in past_records) else 'Before'
            compactions = sum(1 for r in past_records if r['kind'] == 'summarize')
            if phase == 'After' and compactions >= 2:
                fork_tokens = all_replies.get('tokensAfter2', all_replies.get('tokensAfter'))
            else:
                fork_tokens = all_replies.get('tokens' + phase)
        if kind == 'turn' and all_replies.get('turnDelayMs'):
            time.sleep(float(all_replies['turnDelayMs']) / 1000.0)
        if kind == 'grader':
            text = pick_fork(all_replies.get('grader', '{"grades": []}'), 'grader')
            text = filter_ids(text, asked_grade_ids(joined), 'grades')
        elif kind == 'fork':
            delay = all_replies.get('delayMs')
            if delay:
                time.sleep(float(delay) / 1000.0)
            if 'restore map' in joined:
                after_count = 0
                text = pick_fork(all_replies.get('map', all_replies['fork']), 'map')
            elif 'Audit the restore note' in joined:
                text = pick_fork(all_replies.get('audit', all_replies['fork']), 'audit')
            elif 'not known' in joined and after_count >= 1:
                text = pick_fork(all_replies.get('audit', all_replies['fork']), 'audit')
            elif 'not known' in joined:
                last_map = max((r['i'] for r in past_records if r.get('sub') == 'map'), default=0)
                phase = 'After' if any(r['kind'] == 'summarize' and r['i'] > last_map for r in past_records) else 'Before'
                if phase == 'After':
                    after_count += 1
                text = pick_fork(all_replies.get('quiz' + phase, all_replies['fork']), 'quiz-' + phase.lower())
            else:
                text = all_replies['fork']
            if all_replies.get('emptyQuiz') and 'not known' in joined:
                text = ''
        else:
            text = all_replies[kind]

        record = {
            'i': next(counter),
            'kind': kind,
            'model': data.get('model'),
            'nmsg': len(messages),
            'tools': len(data.get('tools', [])),
            'stream': bool(data.get('stream')),
            'user_texts': texts,
            'summary_present': 'SUMMARYMARK' in all_text,
            'sub': 'map' if kind == 'fork' and 'restore map' in joined else ('audit' if kind == 'fork' and after_count >= 1 and 'not known' in joined else None),
            'reply': text[:400],
        }
        past_records.append(record)
        with open(LOG, 'a') as f:
            f.write(json.dumps(record) + '\n')

        tokens = fork_tokens if fork_tokens is not None else read_control('tokens')
        try:
            reported = int(tokens) if tokens is not None else 20000
        except ValueError:
            reported = 20000
        usage = {
            'input_tokens': reported,
            'output_tokens': 5,
            'cache_creation_input_tokens': 0,
            'cache_read_input_tokens': 0,
        }
        message = {
            'id': 'msg_%d' % record['i'],
            'type': 'message',
            'role': 'assistant',
            'model': data.get('model'),
            'content': [],
            'stop_reason': None,
            'stop_sequence': None,
            'usage': usage,
        }
        tool_block = None
        # Only the request whose last user message is the TOOL prompt fires a
        # tool call; the tool_result follow-up in the same turn must not.
        last_user = next((m for m in reversed(messages) if m.get('role') == 'user'), None)
        has_tool_result = last_user is not None and isinstance(last_user.get('content'), list) and any(
            isinstance(part, dict) and part.get('type') == 'tool_result' for part in last_user['content'])
        prompt = texts[-1] if texts and texts[-1].startswith('TOOL:') and not has_tool_result else None
        if prompt is not None:
            rest = prompt[len('TOOL:'):].strip()
            parts = rest.split()
            path = parts[1] if len(parts) > 1 else '/etc/hostname'
            label = ' '.join(parts[2:])
            tool_block = {'type': 'tool_use', 'id': 'toolu_%d' % record['i'], 'name': 'Read',
                          'input': {'file_path': path or '/etc/hostname'}}
            message['stop_reason'] = 'tool_use'
            text = label or ''
        elif text.startswith('TOOL:'):
            rest = text[len('TOOL:'):].strip()
            parts = rest.split()
            path = parts[1] if len(parts) > 1 else '/etc/hostname'
            label = ' '.join(parts[2:])
            tool_block = {'type': 'tool_use', 'id': 'toolu_%d' % record['i'], 'name': 'Read',
                          'input': {'file_path': path or '/etc/hostname'}}
            message['stop_reason'] = 'tool_use'
            text = label or ''
        if not data.get('stream'):
            message['content'] = ([tool_block] if tool_block else []) + [{'type': 'text', 'text': text}]
            if message['stop_reason'] is None:
                message['stop_reason'] = 'end_turn'
            return self.send_json(200, message)

        self.send_response(200)
        self.send_header('content-type', 'text/event-stream')
        self.end_headers()
        events = [
            ('message_start', {'message': message}),
        ]
        if tool_block:
            events += [
                ('content_block_start', {'index': 0, 'content_block': tool_block}),
                ('content_block_stop', {'index': 0}),
            ]
        events += [
            ('content_block_start', {'index': 1 if tool_block else 0, 'content_block': {'type': 'text', 'text': ''}}),
            ('content_block_delta', {'index': 1 if tool_block else 0, 'delta': {'type': 'text_delta', 'text': text}}),
            ('content_block_stop', {'index': 1 if tool_block else 0}),
            ('message_delta', {
                'delta': {'stop_reason': message['stop_reason'] or 'end_turn', 'stop_sequence': None},
                'usage': {'output_tokens': 5, 'input_tokens': reported,
                          'cache_read_input_tokens': 0, 'cache_creation_input_tokens': 0},
            }),
            ('message_stop', {}),
        ]
        for name, payload in events:
            self.wfile.write(('event: %s\ndata: %s\n\n' % (name, json.dumps(dict(type=name, **payload)))).encode())
            self.wfile.flush()


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
port = server.server_address[1]
with open(os.path.join(STATE, 'port'), 'w') as f:
    f.write(str(port))
server.serve_forever()
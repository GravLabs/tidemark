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
}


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
        out[key] = str(value)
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
        data = json.loads(self.rfile.read(length) or b'{}')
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
        last = texts[-1] if texts else ''
        if 'QUIZ-' in last:
            kind = 'fork'
        elif 'summary' in last.lower() and 'detailed' in last.lower():
            kind = 'summarize'
        else:
            kind = 'turn'
        text = replies()[kind]

        record = {
            'i': next(counter),
            'kind': kind,
            'model': data.get('model'),
            'nmsg': len(messages),
            'tools': len(data.get('tools', [])),
            'stream': bool(data.get('stream')),
            'user_texts': texts,
            'summary_present': 'SUMMARYMARK' in all_text,
        }
        with open(LOG, 'a') as f:
            f.write(json.dumps(record) + '\n')

        tokens = read_control('tokens')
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
        if not data.get('stream'):
            message['content'] = [{'type': 'text', 'text': text}]
            message['stop_reason'] = 'end_turn'
            return self.send_json(200, message)

        self.send_response(200)
        self.send_header('content-type', 'text/event-stream')
        self.end_headers()
        events = [
            ('message_start', {'message': message}),
            ('content_block_start', {'index': 0, 'content_block': {'type': 'text', 'text': ''}}),
            ('content_block_delta', {'index': 0, 'delta': {'type': 'text_delta', 'text': text}}),
            ('content_block_stop', {'index': 0}),
            ('message_delta', {
                'delta': {'stop_reason': 'end_turn', 'stop_sequence': None},
                'usage': {'output_tokens': 5},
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
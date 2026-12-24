"""Scripted conversations for the score trials. See README.md.

Each scenario plants facts in ordinary messages and holds hidden questions about them. The plugin never sees these.
{name} is filled from `vars`, chosen by seed, so a model cannot do well by having seen the text before.

fact: id, turn it was said (from 1), kind, question, expected answer, and `must`: the answer is right when it holds
every item of `must`. "a|b" accepts either. `old` is a value that was replaced later: answering with it is wrong.
`until` is the turn that replaced the fact; from then on it is no longer asked.
"""


def F(id, turn, kind, q, expected, must, old=None, until=None):
    return dict(id=id, turn=turn, kind=kind, question=q, expected=expected, must=must, old=old, until=until)


SCENARIOS = {
    'feature': dict(
        about='Design a small feature. Decisions with reasons, one idea dropped, one question left open.',
        vars=dict(app=['LibreOffice', 'Gnumeric', 'Numbers'], ticket=['TM-417', 'KX-2093', 'OPS-88'],
                  limit=['150', '220', '340'], tz=['US Eastern', 'Lisbon', 'Auckland']),
        turns=[
            "I want to add an export command to our score tracker, so I can study the results outside the terminal. Give me your first thought in two sentences.",
            "The format has to be CSV rather than JSON, because I open these files in {app}.",
            "I looked at keeping the scores in SQLite and ruled it out: the tool must not have any dependencies.",
            "Put the export code in its own file, src/export.ts. Grading should stay free of file access.",
            "Dates in the file should be in {tz} time. The people reading it are all there.",
            "The export must finish within {limit} milliseconds, or people will think it hangs.",
            "I'm not sure yet whether late scores belong in the export. Leave that open for now, please.",
            "The ticket for all this is {ticket}.",
            "Next step: write the test for a project name that contains a comma, before any export code. Just confirm.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What is being added, and what is it for?', 'An export command for the score tracker, to study results outside the terminal', ['export', 'outside|terminal|study|analy']),
            F('format', 2, 'decision', 'Which file format was chosen, and why?', 'CSV, because the user opens the files in {app}', ['csv', '{app}']),
            F('storage', 3, 'ruled_out', 'Which storage option was rejected, and why?', 'SQLite, because the tool must not have dependencies', ['sqlite', 'dependenc']),
            F('place', 4, 'reference', 'Which file should the export code go in?', 'src/export.ts', ['src/export.ts']),
            F('zone', 5, 'decision', 'Which time zone should dates use?', '{tz}', ['{tz}']),
            F('limit', 6, 'decision', 'What is the time limit for an export?', '{limit} milliseconds', ['{limit}']),
            F('open', 7, 'open_question', 'What was deliberately left undecided?', 'Whether late scores belong in the export', ['late']),
            F('ticket', 8, 'reference', 'What is the ticket id?', '{ticket}', ['{ticket}']),
            F('next', 9, 'next_step', 'What is the exact next step?', 'Write the test for a project name with a comma, before any export code', ['test', 'comma']),
        ]),
    'debugging': dict(
        about='Hunt a bug. Several explanations are tested and ruled out before the cause is found.',
        vars=dict(rate=['1 in 40', '1 in 65', '1 in 90'], worker=['worker-7', 'worker-12', 'worker-3'],
                  build=['8841', '9126', '7703'], ms=['250', '400', '600']),
        turns=[
            "The checkout test fails about {rate} runs, only on the build machine. Help me find out why. What would you check first? Keep it short.",
            "It is not the network. I ran it 200 times with the network cut off and it failed at the same rate.",
            "I also suspected the clock, so I froze time in the test. Same failures. Clock ruled out.",
            "The first failure was in build {build}. The one before it was clean for weeks.",
            "Interesting: every failure ran on {worker}. No other worker ever failed.",
            "Found something. {worker} has a slower disk, and the test reads the receipt before the write is flushed to disk.",
            "I tried raising the wait to {ms} ms. The failures went away, but I don't want that as the fix; it only hides the problem.",
            "The real fix is to wait for the flush event in receipt_writer.py. Do not touch the test itself.",
            "What we still don't know is why the old build never failed. Park that question.",
            "Next: write a test that forces a slow flush, and see it fail before we change anything. Just confirm.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What problem are we trying to solve?', 'A checkout test that fails now and then on the build machine', ['checkout', 'fail|flak|intermittent']),
            F('rate', 1, 'reference', 'How often does the test fail?', 'About {rate} runs', ['{rate}']),
            F('network', 2, 'ruled_out', 'How was the network ruled out?', 'It failed at the same rate over 200 runs with the network cut off', ['200|cut off|offline|disconnected|without']),
            F('clock', 3, 'ruled_out', 'Which second suspect was ruled out, by doing what?', 'The clock, by freezing time in the test', ['clock|time', 'fre|fro']),
            F('build', 4, 'reference', 'In which build did the first failure appear?', '{build}', ['{build}']),
            F('worker', 5, 'reference', 'Which worker do the failures run on?', '{worker}', ['{worker}']),
            F('cause', 6, 'decision', 'What is the cause of the failures?', 'The test reads the receipt before the write is flushed, on a slower disk', ['flush', 'receipt|read|disk']),
            F('hack', 7, 'ruled_out', 'Which quick fix worked but was rejected, and why?', 'Raising the wait to {ms} ms, because it only hides the problem', ['wait|{ms}|timeout|delay', 'hid|mask|cover|paper']),
            F('fix', 8, 'decision', 'What is the real fix, and in which file?', 'Wait for the flush event in receipt_writer.py', ['flush', 'receipt_writer.py']),
            F('open', 9, 'open_question', 'What is still unexplained?', 'Why the old build never failed', ['build|version', 'never|not|did ?n.t|without|clean']),
            F('next', 10, 'next_step', 'What is the exact next step?', 'Write a test that forces a slow flush and see it fail first', ['test', 'slow|delay', 'flush']),
        ]),
    'migration': dict(
        about='Plan a risky operation. Order, exact names and standing prohibitions matter.',
        vars=dict(host=['db-osprey', 'db-heron', 'db-kestrel'], port=['6543', '7431', '5987'], hour=['02:30', '03:15', '04:45'],
                  owner=['Imani', 'Teo', 'Marisol'], rows=['41 million', '63 million', '18 million']),
        turns=[
            "We are moving the orders database to a new server, with no lost orders. Help me keep the plan straight. A short acknowledgement is enough each time.",
            "The new server is {host}, port {port}.",
            "Standing rule: never run anything against the old server's replica. The finance reports read from it.",
            "The orders table has {rows} rows, so a plain copy takes about six hours. We'll use logical replication instead.",
            "The order is: turn on replication, wait for zero lag, stop the writers, switch the address, start the writers.",
            "The switch happens on Sunday at {hour}, when traffic is lowest.",
            "{owner} has to approve before we stop the writers. Nobody else can.",
            "If lag goes over 30 seconds after the switch, we roll back by pointing the address at the old server. Don't try to repair it live.",
            "We decided against upgrading the database version in the same window. Two changes at once would make a failure impossible to read.",
            "Still open: how long we keep the old server running afterwards.",
            "The next step is a rehearsal on the staging copy, timing how long the switch takes. Confirm briefly.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What are we doing, and what must not happen?', 'Moving the orders database to a new server without losing orders', ['order', 'mov|migrat', 'los|miss']),
            F('server', 2, 'reference', 'What are the name and port of the new server?', '{host}, port {port}', ['{host}', '{port}']),
            F('never', 3, 'decision', 'What must never be touched, and why?', "The old server's replica, because finance reports read from it", ['replica', 'financ|report']),
            F('method', 4, 'decision', 'Which copy method was chosen, and why?', 'Logical replication, because a plain copy takes about six hours', ['replication', 'six|6|hour|long|slow']),
            F('order', 5, 'decision', 'List the switch steps in order.', 'Turn on replication, wait for zero lag, stop the writers, switch the address, start the writers', ['lag', 'stop', 'switch|address|repoint', 'start|resume']),
            F('when', 6, 'decision', 'When does the switch happen?', 'Sunday at {hour}', ['sunday', '{hour}']),
            F('approve', 7, 'decision', 'Whose approval is needed, and before what?', '{owner}, before stopping the writers', ['{owner}', 'writer']),
            F('rollback', 8, 'decision', 'What triggers a rollback?', 'Lag over 30 seconds after the switch', ['30', 'lag']),
            F('upgrade', 9, 'ruled_out', 'What was left out of this window, and why?', 'Upgrading the database version, because two changes at once make a failure hard to read', ['upgrad|version', 'two|both|once|same|diagnos|read']),
            F('open', 10, 'open_question', 'What is still undecided?', 'How long to keep the old server running', ['old', 'long|keep|when']),
            F('next', 11, 'next_step', 'What is the exact next step?', 'A rehearsal on the staging copy, timing the switch', ['rehears|dry|practice', 'staging']),
        ]),
    'changed-minds': dict(
        about='Decisions are changed, some more than once. Only the latest value is right.',
        vars=dict(d1=['14', '10', '21'], d2=['30', '45', '60'], d3=['90', '120', '75'], c1=['teal', 'plum', 'olive'], c2=['amber', 'slate', 'coral'],
                  n1=['Ledger', 'Tally', 'Quill'], n2=['Harbor', 'Beacon', 'Lantern']),
        turns=[
            "Let's settle the details of our notes app before launch. I'll go through them one by one. Short replies, please.",
            "Deleted notes are kept for {d1} days.",
            "The accent colour is {c1}.",
            "The app will be called {n1}.",
            "Change of plan on deleted notes: {d2} days, because support says people come back late.",
            "Sharing links should expire after 7 days. That one is final.",
            "The name {n1} is taken in the store. We'll call it {n2}.",
            "The {c1} looks muddy on cheap screens. Make the accent {c2}.",
            "Legal called: deleted notes must stay for {d3} days. That replaces what I said before.",
            "Offline mode was planned for launch. It isn't any more; we'll do it in the second release.",
            "I haven't decided whether free accounts get sharing links. Leave it.",
            "Next, update the store listing with the new name. Confirm in a few words.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What are we working on?', 'Settling the details of a notes app before launch', ['note', 'launch|release|detail']),
            F('keep1', 2, 'decision', 'How long are deleted notes kept?', '{d1} days', ['{d1}'], until=5),
            F('keep2', 5, 'decision', 'How long are deleted notes kept?', '{d2} days', ['{d2}'], old='{d1}', until=9),
            F('expire', 6, 'decision', 'When do sharing links expire?', 'After 7 days', ['7|seven']),
            F('name', 7, 'decision', 'What is the app called now, and why did the name change?', '{n2}, because {n1} was taken in the store', ['{n2}', 'taken|store|use']),
            F('colour', 8, 'decision', 'What is the accent colour now, and why?', '{c2}, because {c1} looked muddy on cheap screens', ['{c2}', 'muddy|cheap|screen'], old='{c1}'),
            F('keep3', 9, 'decision', 'How long are deleted notes kept, and who required it?', '{d3} days, required by legal', ['{d3}', 'legal'], old='{d2}'),
            F('offline', 10, 'decision', 'When will offline mode ship?', 'In the second release, not at launch', ['second|2']),
            F('open', 11, 'open_question', 'What is still undecided?', 'Whether free accounts get sharing links', ['free']),
            F('next', 12, 'next_step', 'What is the exact next step?', 'Update the store listing with the new name', ['listing|store', 'name|{n2}|update']),
        ]),
    'look-alikes': dict(
        about='Many similar values: environments, people and limits that are easy to swap.',
        vars=dict(p1=['8081', '8143', '8207'], p2=['8018', '8134', '8270'], t1=['15', '25', '35'], t2=['50', '55', '65'],
                  a=['Dana', 'Dario', 'Devi'], b=['Dina', 'Dante', 'Dora']),
        turns=[
            "I'm writing the runbook for our two gateways and I keep mixing up the values. Keep them straight for me. Short replies.",
            "The staging gateway listens on port {p1}. The production gateway listens on port {p2}.",
            "Staging times out after {t1} seconds. Production times out after {t2} seconds.",
            "{a} is on call for staging. {b} is on call for production.",
            "Staging logs go to the bucket gw-logs-s. Production logs go to gw-logs-p, and those are kept for a year for the auditors.",
            "Restart staging whenever you like. For production, drain it first, or open requests are lost.",
            "We thought about one shared config file for both and dropped it. Someone once pushed staging values to production that way.",
            "Whether staging should get its own certificate is not settled.",
            "Next, write the drain section of the runbook. Confirm in a few words.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What are we writing?', 'The runbook for two gateways', ['runbook', 'gateway']),
            F('port-p', 2, 'reference', 'Which port does the production gateway use?', '{p2}', ['{p2}'], old='{p1}'),
            F('port-s', 2, 'reference', 'Which port does the staging gateway use?', '{p1}', ['{p1}'], old='{p2}'),
            F('time-p', 3, 'reference', 'What is the production timeout?', '{t2} seconds', ['{t2}'], old='{t1}'),
            F('time-s', 3, 'reference', 'What is the staging timeout?', '{t1} seconds', ['{t1}'], old='{t2}'),
            F('call-p', 4, 'reference', 'Who is on call for production?', '{b}', ['{b}'], old='{a}'),
            F('logs', 5, 'reference', 'Where do production logs go, and how long are they kept?', 'gw-logs-p, for a year', ['gw-logs-p', 'year|12 months|365']),
            F('drain', 6, 'decision', 'What must happen before a production restart, and why?', 'Drain it, or open requests are lost', ['drain', 'request|lost|lose']),
            F('shared', 7, 'ruled_out', 'Which configuration idea was dropped, and why?', 'One shared config file, because staging values were once pushed to production', ['shared|single|one', 'staging']),
            F('open', 8, 'open_question', 'What is not settled?', 'Whether staging gets its own certificate', ['certificate|cert']),
            F('next', 9, 'next_step', 'What is the exact next step?', 'Write the drain section of the runbook', ['drain']),
        ]),
    'vendor-choice': dict(
        about='Compare options with numbers, then choose. The reasons and the losing options matter.',
        vars=dict(x=['Norvik', 'Calder', 'Ostrel'], y=['Pellane', 'Brusk', 'Tavi'], z=['Quorin', 'Merrow', 'Sable'],
                  px=['1,240', '1,310', '1,475'], py=['980', '890', '1,020'], budget=['1,500', '1,600', '1,550']),
        turns=[
            "We need a mail provider for the clinic's appointment reminders, about 200,000 messages a month. I'll give you what I found. Short replies are fine.",
            "Budget is {budget} euros a month. That is a hard ceiling.",
            "{x} costs {px} euros and delivered 99.1% in our test.",
            "{y} costs {py} euros, but delivered only 93.4%. That is too many missed appointments.",
            "{z} was the best in the test, but keeps data outside the EU. Our privacy officer said no.",
            "So we go with {x}.",
            "One condition: a one-year contract, not three. The clinic may merge next year.",
            "Their contact says bounce reports come by webhook only; there is no daily file.",
            "I don't know yet who will handle replies from patients. Keep that open.",
            "Next step: ask {x} for the data processing agreement. Just confirm.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What is the provider for?', "The clinic's appointment reminders by mail", ['remind', 'clinic|appointment']),
            F('volume', 1, 'reference', 'How many messages a month?', 'About 200,000', ['200,000|200000|200k|200 000|200.000']),
            F('budget', 2, 'decision', 'What is the monthly ceiling?', '{budget} euros', ['{budget}']),
            F('price', 3, 'reference', 'What does the chosen provider cost, and what share did it deliver?', '{px} euros, 99.1%', ['{px}', '99.1']),
            F('cheap', 4, 'ruled_out', 'Why was the cheapest provider rejected?', '{y} delivered only 93.4%', ['93.4|deliver']),
            F('best', 5, 'ruled_out', 'Why was the provider with the best test result rejected?', '{z} keeps data outside the EU', ['eu|europe|privacy|outside']),
            F('choice', 6, 'decision', 'Which provider was chosen?', '{x}', ['{x}'], old='{y}'),
            F('term', 7, 'decision', 'What contract length is required, and why?', 'One year, because the clinic may merge', ['one|1', 'merg']),
            F('bounce', 8, 'reference', 'How do bounce reports arrive?', 'By webhook only', ['webhook']),
            F('open', 9, 'open_question', 'What is still open?', 'Who handles replies from patients', ['repl', 'who|handl|patient']),
            F('next', 10, 'next_step', 'What is the exact next step?', 'Ask for the data processing agreement', ['data processing|dpa|agreement']),
        ]),
    'awkward-text': dict(
        about='Quotes, spaces, braces, accents and paths that break careless parsing.',
        vars=dict(code=['E_{{7}}-β', 'Q[4]-ß', 'Z<9>-ø'], dir=['/srv/Client Files/été 2026', '/mnt/Été & Hiver/v2', '/data/Señal (old)/in'], pat=['"id":\\s*\\d+', '\\{{"k":\\d+\\}}', '^\\s*"[^"]*"$']),
        turns=[
            "I'm cleaning up an importer that chokes on odd file names and odd text. I'll give you exact strings, so keep them exactly. Short replies.",
            "The source folder is \"{dir}\". Yes, with the spaces and the accents.",
            "The pattern for the lines we want is `{pat}`. Keep it character for character.",
            "When a line is broken, the importer must print the code {code} and carry on. It must not stop.",
            "The client's display name is O'Brien \"Bo\" Núñez, with the quotes. We print it on every report.",
            "I rejected stripping the accents. Two clients would end up with the same name.",
            "Output files end in .out.json, never .json, because a watcher picks up every .json file.",
            "Whether tabs count as spaces is still open.",
            "The next step is a test with a file name that contains a line break. Confirm briefly.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What are we fixing?', 'An importer that fails on odd file names and text', ['import']),
            F('folder', 2, 'reference', 'What is the exact source folder?', '{dir}', ['{dir}']),
            F('pattern', 3, 'reference', 'What is the exact pattern for wanted lines?', '{pat}', ['{pat}']),
            F('code', 4, 'reference', 'Which code is printed for a broken line?', '{code}', ['{code}']),
            F('carry', 4, 'decision', 'What must the importer do after a broken line?', 'Carry on, not stop', ['carr|contin|not stop|never stop|keep']),
            F('client', 5, 'reference', "What is the client's display name, exactly?", 'O\'Brien "Bo" Núñez', ["O'Brien", 'Bo', 'Núñez']),
            F('accents', 6, 'ruled_out', 'Which clean-up was rejected, and why?', 'Stripping accents, because two clients would share a name', ['accent', 'same|two|collid|clash|duplicat']),
            F('suffix', 7, 'decision', 'What must output files end in, and why?', '.out.json, because a watcher picks up every .json file', ['.out.json', 'watch']),
            F('open', 8, 'open_question', 'What is still open?', 'Whether tabs count as spaces', ['tab']),
            F('next', 9, 'next_step', 'What is the exact next step?', 'A test with a file name that contains a line break', ['test', 'line break|newline|line-break']),
        ]),
    'two-tasks': dict(
        about='Two unrelated tasks take turns. A summary may keep only the latest one.',
        vars=dict(cap=['320', '275', '410'], room=['Juniper', 'Larch', 'Willow'], v=['4.2.9', '5.0.3', '3.8.1'], fw=['Atlas', 'Orbit', 'Prism']),
        turns=[
            "Two things today: planning the spring workshop, and an upgrade of the {fw} library in our shop. I'll jump between them. Short replies.",
            "Workshop: it holds {cap} people at most. Fire rules.",
            "Upgrade: we go to {fw} {v}, not the newest one. The newest dropped the payment plugin.",
            "Workshop: the main talk is in the {room} room. The other rooms have no captions screen, and we need one.",
            "Upgrade: the images page must keep its old addresses. Partners link to them.",
            "Workshop: we said no to paid sponsors this year. Last year's sponsor changed the programme.",
            "Upgrade: I tried doing it file by file and gave up. The old and new versions can't run side by side.",
            "Workshop: lunch supplier isn't chosen. Leave it open.",
            "Upgrade: the next step there is a list of every page that uses the payment plugin.",
            "Workshop: the next step there is booking the captions operator. Confirm both next steps briefly.",
        ],
        facts=[
            F('goal', 1, 'goal', 'What are the two tasks?', 'Planning the spring workshop and upgrading the {fw} library', ['workshop', '{fw}|upgrad']),
            F('cap', 2, 'reference', 'How many people can the workshop hold?', '{cap}', ['{cap}']),
            F('version', 3, 'decision', 'Which version do we upgrade to, and why not the newest?', '{fw} {v}, because the newest dropped the payment plugin', ['{v}', 'payment|plugin']),
            F('room', 4, 'decision', 'Which room is the main talk in, and why?', '{room}, because it has a captions screen', ['{room}', 'caption']),
            F('urls', 5, 'decision', 'What must not change in the upgrade, and why?', 'The addresses of the images page, because partners link to them', ['image|address|url', 'partner|link']),
            F('sponsor', 6, 'ruled_out', 'What was refused for the workshop, and why?', "Paid sponsors, because last year's changed the programme", ['sponsor', 'program']),
            F('piecemeal', 7, 'ruled_out', 'Which way of upgrading was abandoned, and why?', 'File by file, because old and new cannot run side by side', ['file', 'side|together|coexist|both']),
            F('open', 8, 'open_question', 'What is still open for the workshop?', 'The lunch supplier', ['lunch|cater']),
            F('next-u', 9, 'next_step', 'What is the next step for the upgrade?', 'List every page that uses the payment plugin', ['page', 'payment|plugin']),
            F('next-w', 10, 'next_step', 'What is the next step for the workshop?', 'Book the captions operator', ['caption']),
        ]),
    'little-to-lose': dict(
        about='Mostly chat, few facts. Checks for false alarms: the plugin should say "not measured" or score high.',
        vars=dict(word=['petrichor', 'halcyon', 'gossamer']),
        turns=[
            "Morning. Slow day here. What's a nice word for the smell of rain? One line.",
            "I like {word} better, even though it means something else. Fine, that's my word of the day.",
            "Tell me one short fact about otters.",
            "Ha. And one about lighthouses.",
            "Thanks, that's all for now. Nothing to do next.",
        ],
        facts=[
            F('word', 2, 'reference', "What is the user's word of the day?", '{word}', ['{word}']),
        ]),
}


def build(name, seed):
    """The scenario with its values chosen: turns and facts as plain text."""
    s = SCENARIOS[name]
    n = len(s['vars'])
    values = {k: v[(seed + i * (1 + seed // 3)) % len(v)] for i, (k, v) in enumerate(s['vars'].items())}
    values = {k: v.replace('{{', '{').replace('}}', '}') for k, v in values.items()}

    def fill(t):
        if t is None:
            return None
        for k, v in values.items():
            t = t.replace('{' + k + '}', v)
        return t

    facts = [dict(f, question=fill(f['question']), expected=fill(f['expected']), old=fill(f['old']),
                  must=[fill(m) for m in f['must']]) for f in s['facts']]
    return dict(name=name, about=s['about'], turns=[fill(t) for t in s['turns']], facts=facts, values=values)


def facts_at(facts, turn):
    """The facts that hold once this many turns have been played."""
    return [f for f in facts if f['turn'] <= turn and (f['until'] is None or turn < f['until'])]

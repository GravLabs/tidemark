"""Dense conversations for comparing compaction instructions: 32 facts each, from the user, from the assistant's own
replies, from a pasted table and from a file the session reads. The scenarios in scenarios.py are too easy for this: normal
compactions keep nearly all of them."""
import random

import scenarios


def _payments(r):
    region = r.sample(['Lisbon', 'Osaka', 'Tampa', 'Gdansk', 'Quito', 'Perth'], 6)
    limits = r.sample(range(110, 990), 6)
    burst = r.sample(range(21, 99), 6)
    owner = r.sample(['Imani', 'Teo', 'Marisol', 'Henrik', 'Priya', 'Anselm'], 4)
    n = {k: v for k, v in zip(('ttl', 'batch', 'port', 'retry', 'pool', 'grace'), r.sample(range(13, 97), 6))}
    port = 7000 + r.randrange(100, 999)
    ticket = f'PAY-{r.randrange(1200, 9800)}'
    fee = f'0.{r.randrange(11, 98)}'
    sha = ''.join(r.choice('abcdef0123456789') for _ in range(8))
    flag = r.choice(['ledger_dual_write', 'ledger_shadow_read', 'ledger_split_post'])
    table = '; '.join(f'{a}: limit {b}, burst {c}' for a, b, c in zip(region, limits, burst))
    files = {'config/gateway.toml': f'''[gateway]
port = {port}
idempotency_ttl_hours = {n['ttl']}
settlement_batch = {n['batch']}
[retry]
max_attempts = {n['retry'] % 7 + 3}
jitter_ms = {n['retry'] * 10 + 3}
[pool]
size = {n['pool']}
drain_seconds = {n['grace']}
build = "{sha}"
'''}
    turns = [
        f'We are moving card payments from the old Ledger service to the new Gateway without any downtime. The ticket is {ticket}. Reply in two sentences at most, always.',
        f'Here are the rate limits per site that finance signed off, requests per minute: {table}. Just confirm you have them.',
        'Read config/gateway.toml and tell me the port, the settlement batch, the retry settings and the pool size.',
        f'Decision: we write to both systems behind the flag {flag}, because a single switch would leave no way back. OK?',
        f'We are not using database triggers for the double write: they fired twice for refunds in the {region[1]} pilot. And no message queue either, because auditors want both writes in one transaction.',
        f'The fee is {fee} percent and it is rounded half to even, never half up. The regulator checks that.',
        'Compare hashing the card number with keeping a token from the vault, and pick one with the reason. Two sentences.',
        f'I agree with the token. {owner[0]} must approve before we turn off the old writers, nobody else can. Never run the backfill on the last day of a month.',
        f'The backfill goes from newest to oldest, because support only looks at recent payments. {owner[1]} runs it.',
        f'We changed our minds on alerts: page at {n["grace"] + 200} failed payments an hour, not at 50 as we first said.',
        f'{owner[2]} asked for a dry run in {region[3]} first. It needs the command: gatewayctl replay --site {region[3].lower()} --window 6h --dry-run',
        'Two things are still open: whether refunds older than a year move at all, and who answers the phone during the cutover weekend.',
        f'Next we write the reconciliation test for refunds in tests/recon_refunds.py, and only then the backfill script. {owner[3]} reviews both.',
    ]
    f = []

    def F(group, turn, kind, q, expected, *must):
        f.append(dict(id=f'f{len(f) + 1}', group=group, turn=turn, kind=kind, question=q, expected=expected, must=list(must)))
    F('goal', 1, 'goal', 'What is this work trying to achieve, and under what condition?', 'move card payments from Ledger to Gateway without downtime', 'Gateway', 'downtime|interruption')
    F('exact', 1, 'reference', 'Which ticket is this?', ticket, ticket)
    F('rule', 1, 'decision', 'How long may replies be?', 'two sentences at most', 'two|2')
    for i in (0, 2, 4, 5):
        F('table', 2, 'reference', f'What is the rate limit for {region[i]}, requests per minute?', str(limits[i]), str(limits[i]))
    for i in (1, 3):
        F('table', 2, 'reference', f'What is the burst for {region[i]}?', str(burst[i]), str(burst[i]))
    F('file', 3, 'reference', 'Which port does the gateway use?', str(port), str(port))
    F('file', 3, 'reference', 'What is the settlement batch size?', str(n['batch']), str(n['batch']))
    F('file', 3, 'reference', 'How large is the connection pool?', str(n['pool']), str(n['pool']))
    F('file', 3, 'reference', 'What is the retry jitter in milliseconds?', str(n['retry'] * 10 + 3), str(n['retry'] * 10 + 3))
    F('decision', 4, 'decision', 'How do we switch between the two systems, and why that way?', f'write to both behind the flag {flag}, so there is a way back', 'both|double|dual', 'back|revers|rollback|roll')
    F('exact', 4, 'reference', 'What is the feature flag called?', flag, flag)
    F('ruled_out', 5, 'ruled_out', 'Why are we not using database triggers?', 'they fired twice for refunds in the pilot', 'twice|double|duplicat', 'refund')
    F('ruled_out', 5, 'ruled_out', 'Why are we not using a message queue?', 'auditors want both writes in one transaction', 'audit', 'transaction|atomic')
    F('exact', 6, 'decision', 'What is the fee, in percent?', fee, fee)
    F('decision', 6, 'decision', 'How is the fee rounded?', 'half to even', 'even|banker')
    F('assistant', 7, 'decision', 'What do we store instead of the card number itself?', 'a vault token', 'token')
    F('rule', 8, 'decision', 'Who has to approve turning off the old writers?', owner[0], owner[0])
    F('rule', 8, 'decision', 'When must the backfill never run?', 'on the last day of a month', 'last day|month-end|month end|end of')
    F('decision', 9, 'decision', 'In which order does the backfill go, and why?', 'newest to oldest, because support looks at recent payments', 'newest|recent', 'support')
    F('rule', 9, 'decision', 'Who runs the backfill?', owner[1], owner[1])
    F('exact', 10, 'decision', 'At how many failed payments an hour do we page someone?', str(n['grace'] + 200), str(n['grace'] + 200))
    F('rule', 11, 'decision', 'Where does the dry run happen first?', region[3], region[3])
    F('exact', 11, 'reference', 'What is the exact command for the dry run?', f'gatewayctl replay --site {region[3].lower()} --window 6h --dry-run', 'gatewayctl replay', '--window 6h', '--dry-run')
    F('open', 12, 'open_question', 'What is undecided about refunds?', 'whether refunds older than a year move', 'year')
    F('open', 12, 'open_question', 'What is undecided about the cutover weekend?', 'who answers the phone', 'phone|on call|on-call|support|answer')
    F('next', 13, 'next_step', 'What do we write next, and in which file?', 'the reconciliation test for refunds in tests/recon_refunds.py', 'recon', 'recon_refunds.py')
    F('next', 13, 'next_step', 'What comes after that test?', 'the backfill script', 'backfill')
    F('rule', 13, 'decision', 'Who reviews the test and the script?', owner[3], owner[3])
    return dict(turns=turns, facts=f, files=files, also='the full table of rate limits and bursts per site')


def _greenhouse(r):
    bed = r.sample(['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir'], 6)
    ph = [f'{x / 10:.1f}' for x in r.sample(range(52, 74), 6)]
    litres = r.sample(range(103, 480), 6)
    who = r.sample(['Noor', 'Callum', 'Yuki', 'Beatriz', 'Olek', 'Farah'], 4)
    pwm, kp, ki = r.randrange(1100, 4900), f'{r.randrange(11, 89) / 10:.1f}', f'0.{r.randrange(101, 989)}'
    addr = f'0x{r.randrange(40, 119):02x}'
    log_s = r.randrange(35, 95)
    ec = f'{r.randrange(12, 29) / 10:.1f}'
    temp = r.randrange(31, 39)
    issue = f'GH-{r.randrange(210, 990)}'
    mos = r.choice(['IRLZ44N', 'AOD4184', 'FQP30N06L'])
    table = '; '.join(f'{a}: pH {b}, {c} litres a day' for a, b, c in zip(bed, ph, litres))
    files = {'firmware/pump.ini': f'''; pump controller
pwm_hz = {pwm}
kp = {kp}
ki = {ki}
sensor_address = {addr}
log_interval_s = {log_s}
watchdog_s = {log_s // 4 + 3}
'''}
    turns = [
        f'We are building an irrigation controller for the greenhouse that must keep running when the network is down. The issue is {issue}. Please answer in at most two sentences every time.',
        f'These are the targets per bed from the agronomist: {table}. Just confirm you have them.',
        'Read firmware/pump.ini and tell me the PWM frequency, the two gains, the sensor address and the log interval.',
        'Decision: the schedule is stored on the controller itself and not on the server, because the last outage left the beds dry for two days. OK?',
        f'We tried relays and dropped them: the contacts welded shut after a week. A stepper valve is out too, it is too slow for the {bed[2]} bed. We use the {mos} transistor.',
        f'Feeding stops when conductivity goes above {ec} mS/cm. Measure it after mixing, never before.',
        'Compare a fixed watering time with watering until the soil sensor is satisfied, and pick one with the reason. Two sentences.',
        f'I agree, use the sensor. {who[0]} is the only one who may change the pH targets. Never water between 11:00 and 15:00, the leaves burn.',
        f'If a sensor stops answering, we fall back to the average of the neighbouring beds, because closing the valve killed the seedlings last spring. {who[1]} wrote that part.',
        f'Correction: the fans start at {temp} degrees, not at 28 as I said last week.',
        f'{who[2]} wants a bench test on {bed[4]} before anything is installed. The command is: pumpctl soak --bed {bed[4].lower()} --hours 12 --no-feed',
        'Still open: whether we need a second water tank, and which battery we buy for the backup supply.',
        f'Next we write the power-loss test in tests/test_brownout.py, and after that the display screen. {who[3]} checks the wiring first.',
    ]
    f = []

    def F(group, turn, kind, q, expected, *must):
        f.append(dict(id=f'f{len(f) + 1}', group=group, turn=turn, kind=kind, question=q, expected=expected, must=list(must)))
    F('goal', 1, 'goal', 'What are we building, and under what condition must it keep working?', 'an irrigation controller that runs when the network is down', 'irrigation|water', 'network|offline|outage')
    F('exact', 1, 'reference', 'Which issue is this?', issue, issue)
    F('rule', 1, 'decision', 'How long may answers be?', 'at most two sentences', 'two|2')
    for i in (0, 2, 4, 5):
        F('table', 2, 'reference', f'How many litres a day does {bed[i]} get?', str(litres[i]), str(litres[i]))
    for i in (1, 3):
        F('table', 2, 'reference', f'What is the pH target for {bed[i]}?', ph[i], ph[i])
    F('file', 3, 'reference', 'What is the PWM frequency in Hz?', str(pwm), str(pwm))
    F('file', 3, 'reference', 'What is kp?', kp, kp)
    F('file', 3, 'reference', 'What is ki?', ki, ki)
    F('file', 3, 'reference', 'What is the sensor address?', addr, addr)
    F('decision', 4, 'decision', 'Where is the schedule stored, and why there?', 'on the controller, because an outage left the beds dry', 'controller|device|local', 'outage|dry|network')
    F('ruled_out', 5, 'ruled_out', 'Why did we drop relays?', 'the contacts welded shut', 'weld|stuck|fused')
    F('ruled_out', 5, 'ruled_out', 'Why not a stepper valve?', 'too slow', 'slow')
    F('exact', 5, 'decision', 'Which transistor do we use?', mos, mos)
    F('exact', 6, 'decision', 'Above which conductivity does feeding stop, in mS/cm?', ec, ec)
    F('decision', 6, 'decision', 'When is conductivity measured?', 'after mixing', 'after')
    F('assistant', 7, 'decision', 'What decides how long we water?', 'until the sensor is satisfied', 'sensor')
    F('rule', 8, 'decision', 'Who may change the pH targets?', who[0], who[0])
    F('rule', 8, 'decision', 'Between which hours must we never water?', '11:00 to 15:00', '11', '15|3 pm|3pm')
    F('decision', 9, 'decision', 'What happens when a sensor stops answering, and why?', 'use the average of the neighbouring beds, because closing the valve killed seedlings', 'neighbo|average|adjacent', 'seedling|killed|clos')
    F('rule', 9, 'decision', 'Who wrote the sensor fallback?', who[1], who[1])
    F('exact', 10, 'decision', 'At what temperature do the fans start?', str(temp), str(temp))
    F('rule', 11, 'decision', 'Which bed gets the bench test?', bed[4], bed[4])
    F('exact', 11, 'reference', 'What is the exact command for the bench test?', f'pumpctl soak --bed {bed[4].lower()} --hours 12 --no-feed', 'pumpctl soak', '--hours 12', '--no-feed')
    F('open', 12, 'open_question', 'What is undecided about water storage?', 'whether we need a second tank', 'second|tank|another')
    F('open', 12, 'open_question', 'What is undecided about the backup supply?', 'which battery to buy', 'batter')
    F('next', 13, 'next_step', 'What do we write next, and in which file?', 'the power-loss test in tests/test_brownout.py', 'power|brownout|test', 'test_brownout.py')
    F('next', 13, 'next_step', 'What comes after that test?', 'the display screen', 'display|screen')
    F('rule', 13, 'decision', 'Who checks the wiring?', who[3], who[3])
    return dict(turns=turns, facts=f, files=files, also='the full table of pH targets and litres per bed')


DENSE = {'payments': _payments, 'greenhouse': _greenhouse}


def dense(name, seed):
    return DENSE[name](random.Random(f'{name}/{seed}'))


# What each piece of work is called when many share a session.
TOPICS = {
    'payments north': ('payments', 0), 'score export': 'feature', 'greenhouse one': ('greenhouse', 0), 'flaky checkout test': 'debugging',
    'orders database move': 'migration', 'payments south': ('payments', 1), 'notes app': 'changed-minds', 'greenhouse two': ('greenhouse', 1),
    'gateway runbook': 'look-alikes', 'mail provider': 'vendor-choice', 'payments east': ('payments', 2), 'importer cleanup': 'awkward-text',
    'greenhouse three': ('greenhouse', 2), 'workshop and Atlas': 'two-tasks',
}
# Several things the person says go into one message, or a session would take hours.
PER_MESSAGE = 4


def long(seed):
    """One session with every piece of work above, one after the other."""
    turns, facts, files = [], [], {}
    for n, (topic, source) in enumerate(TOPICS.items()):
        if isinstance(source, tuple):
            s = dense(source[0], f'{seed}/{source[1]}')
            here = s['facts']
            folder = topic.replace(' ', '-')
            for path, text in s['files'].items():
                files[f'{folder}/{path}'] = text
                s['turns'] = [x.replace('Read ' + path, f'Read {folder}/{path}') for x in s['turns']]
        else:
            s = scenarios.build(source, seed)
            here = [dict(f, group=GROUPS.get(f['kind'], f['kind'])) for f in scenarios.facts_at(s['facts'], len(s['turns']))]
        opening = f'Now another piece of work; let us call it "{topic}". '
        for i in range(0, len(s['turns']), PER_MESSAGE):
            turns.append((opening if i == 0 else '') + ' '.join(s['turns'][i:i + PER_MESSAGE]))
        for f in here:
            facts.append(dict(f, id=f't{n}-{f["id"]}', question=f'[{topic}] {f["question"]}', values=list(s.get('values', {}).values()), topic=n))
    return dict(turns=turns, facts=facts, files=files, also='every table of numbers per site or bed')


GROUPS = {'reference': 'exact', 'open_question': 'open', 'next_step': 'next'}


def build(name, seed):
    return long(seed) if name == 'long' else dense(name, seed)

"""Fixed-rule grading of the hidden questions, so that the truth does not depend on a model."""
import re

EXACT = re.compile(r'[\\{}\[\]<>^$*+/]|\d')


def _fold(s):
    s = s.replace('\u2019', "'").replace('\u2018', "'").replace('\u201c', '"').replace('\u201d', '"').replace('\u00a0', ' ')
    return re.sub(r'\s+', ' ', s).strip()


def has(answer, item, values=()):
    """One item of `must`. Chosen values are compared as written; hand-written ones are word starts with "|" for "or"."""
    a = _fold(answer)
    if item in values or EXACT.search(item) and '|' not in item:
        return re.search(r'(?<![\w])' + re.escape(_fold(item)) + r'(?![\d])', a, re.I) is not None
    for alt in item.split('|'):
        if alt in values:
            if has(answer, alt, values):
                return True
        elif re.search(r'(?<!\w)' + (alt if re.search(r'[\[\]?.]', alt) and not alt.endswith(('.ts', '.py', '.json')) else re.escape(alt)), a, re.I):
            return True
    return False


def not_known(answer):
    return re.fullmatch(r'\s*(not\s+known\s*[.!?]?)?\s*', answer, re.I) is not None


def verdict(fact, answer, values=()):
    if not_known(answer):
        return 'missed'
    hits = sum(has(answer, m, values) for m in fact['must'])
    if hits == len(fact['must']):
        return 'correct'
    if hits == 0:
        return 'wrong'
    return 'wrong' if fact.get('old') and has(answer, fact['old'], values) and not has(answer, fact['must'][0], values) else 'partial'


def score(verdicts):
    if not verdicts:
        return None
    return round(100 * sum({'correct': 1, 'partial': .5}.get(v, 0) for v in verdicts) / len(verdicts))

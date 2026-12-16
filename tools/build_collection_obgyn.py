#!/usr/bin/env python3
"""산부인과 과목 문항을 모아 data/obgyn.json 모음 시험을 만든다.

- topics.json에서 과목(s)이 '산부인과'인 문항만 모은다.
- 원래 시험·번호·단원(topic)과 정답·복수정답·전체정답·채점제외·해설을 그대로 옮긴다.
- 모음 안에서는 연도·시험·번호 순으로 1..N 번호를 새로 매긴다.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
SUBJECT = '산부인과'
OUT_ID = 'obgyn'


def main():
    index = json.loads((DATA / 'index.json').read_text(encoding='utf-8'))
    topics = json.loads((DATA / 'topics.json').read_text(encoding='utf-8'))['map']
    rows = []
    for meta in index['exams']:
        exam = json.loads((DATA / f"{meta['exam_id']}.json").read_text(encoding='utf-8'))
        for q in exam['questions']:
            tt = topics.get(meta['exam_id'], {}).get(str(q['number']))
            if not tt or tt.get('s') != SUBJECT:
                continue
            rows.append((meta.get('exam_date') or '', meta['exam_id'], q['number'], meta, tt, q))
    rows.sort(key=lambda r: (r[0], r[1], r[2]))

    questions = []
    for i, (_, eid, no, meta, tt, q) in enumerate(rows, 1):
        item = {
            'number': i,
            'stem': q.get('stem', ''),
            'options': q.get('options', []),
            'figures': q.get('figures', []),
            'page': q.get('page'),
            'pages': q.get('pages', []),
            'topic': tt.get('t', ''),
            'srcExam': eid,
            'srcNo': no,
            'srcShort': meta.get('short') or f"{meta.get('year')} {meta.get('course')}교시",
            'srcTitle': meta.get('title') or eid,
        }
        for f in ('answer', 'answers', 'answerAll', 'excluded', 'explanation'):
            if f in q and q[f] not in (None, '', [], False):
                item[f] = q[f]
        questions.append(item)

    out = {
        'exam_id': OUT_ID,
        'title': '산과 모음',
        'short': '산과 모음',
        'collection': True,
        'question_count': len(questions),
        'questions': questions,
    }
    (DATA / f'{OUT_ID}.json').write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')

    keyed = sum(1 for q in questions if q.get('answer') or q.get('answers') or q.get('answerAll') or q.get('excluded'))
    explained = sum(1 for q in questions if q.get('explanation'))
    by_topic = {}
    for q in questions:
        by_topic.setdefault(q['topic'], {'total': 0, 'keyed': 0})
        by_topic[q['topic']]['total'] += 1
        if q.get('answer') or q.get('answers') or q.get('answerAll') or q.get('excluded'):
            by_topic[q['topic']]['keyed'] += 1
    summary = {'total': len(questions), 'keyed': keyed, 'unkeyed': len(questions) - keyed, 'explained': explained, 'by_topic': by_topic}
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return summary


if __name__ == '__main__':
    main()

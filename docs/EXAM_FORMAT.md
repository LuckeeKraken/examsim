# Exam file format (`examsim/1`)

Exams export/import as one JSON file (Exams → Export / Import exam file). This is also the target format for the
planned AI PDF/HTML converter: it only needs to emit this JSON and POST it to `/api/admin/exams-import`
(multipart field `file`). Imported exams are saved as drafts.

```json
{
  "format": "examsim/1",
  "exam": { "title": "…", "code": "", "description": "", "instructions": "", "duration_minutes": 90,
            "passing_score": 700, "question_limit": 0, "shuffle_questions": 0, "shuffle_options": 0,
            "partial_credit": 0, "show_score": 1, "allow_review": 1 },
  "questions": [ { "type": "single", "text": "…", "section": "…", "weight": 1, "explanation": "…",
                   "image": "img1", "config": { } } ],
  "media": { "img1": { "mime": "image/png", "name": "fig1.png", "data": "<base64>" } }
}
```

`config` per type (ids are optional; generated when missing):

| type | config |
|---|---|
| `single` | `{"options":[{"text":"…","correct":true},{"text":"…"}]}` exactly one correct, ≥2 options, any count |
| `multiple` | same, one or more correct |
| `dragdrop` | `{"items":[{"id":"i1","text":"SSH"}],"targets":[{"text":"Port 22","answer":"i1"}]}` extra items are distractors |
| `ordering` | `{"items":[{"text":"first"},{"text":"second"}]}` array order = correct order |
| `hotspot` | `{"clicks":1,"regions":[{"shape":"rect","x":10,"y":10,"w":30,"h":20,"correct":true}]}` needs `image`; coordinates are % of the image; shapes `rect`, `ellipse` (bounding box) and `poly` (`"points":[[x,y],…]`) |

**Scoring:** every question has a `weight`; points = weight × (1000 / total weight of the questions in the attempt),
so a perfect paper is always 1000. With `partial_credit` off a question is all-or-nothing.

## CSV import columns
`type, question, weight, section, explanation, image, correct, option_a … option_z (any number), pairs, distractors`
(see the template download in the CSV import dialog).

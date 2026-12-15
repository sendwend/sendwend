---
'@sendwend/core': minor
'sendwend': minor
'@sendwend/studio': minor
---

`emailTemplate`'s `subject` may now be a function of the parsed props, `(props) => string`, so a subject can follow a `locale` prop (mapped from the profile) the way the body does. It is checked against `preview` when declared and by the registry validator before a send; an empty subject string is now refused. `renderEmailSubject` and the `EmailSubject` type are exported.

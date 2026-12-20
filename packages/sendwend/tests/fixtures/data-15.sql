-- Data in the 15.0 tables: a user, a visitor who signed in as them, one who never did, a device
-- held by nobody, an erased user, a segment being seeded.
SET search_path TO workflow;

INSERT INTO event VALUES ('01890000-0000-7000-8000-000000000001','e1','u1','login','2024-01-01','{}'),
 ('01890000-0000-7000-8000-000000000002','e2','visitor:v1','browse','2024-02-01','{}'),
 ('01890000-0000-7000-8000-000000000003','e3','visitor:v2','browse','2024-03-01','{}');
INSERT INTO profile VALUES ('u1','{"name":"Ada"}',NULL),('visitor:v1','{"name":"Guest"}',NULL);
INSERT INTO visitor VALUES ('v1',NULL,'2024-02-01','2024-02-05'),('v2','u1','2024-03-01','2024-03-01');
INSERT INTO device VALUES ('d1','u1','v2','t1','ios','2024-03-01','2024-03-01'),
 ('d2',NULL,'v1','t2','ios','2024-02-01','2024-02-01'),(NULL,NULL,NULL,'t3','android','2024-04-01','2024-04-01');
INSERT INTO suppression VALUES ('u1','email',NULL,'2024-01-02'),('visitor:v2','email',NULL,'2024-03-01');
INSERT INTO erasure VALUES ('gone','2024-01-01','2024-01-02');
INSERT INTO segment_member VALUES ('s','u1','2024-01-01','o'),('s','visitor:v2','2024-01-01','o');
INSERT INTO entry VALUES ('w','u1','i1','o','h','exited','2024-01-01',NULL,NULL),('w','visitor:v1','i2','o','h','exited','2024-02-01',NULL,NULL);
INSERT INTO segment VALUES ('s','{}','h','2024-01-01','u1');

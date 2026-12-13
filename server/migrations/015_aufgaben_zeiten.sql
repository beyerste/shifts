-- Optionale Anfangs- und Endzeit einer Aufgabe (beide oder keine)
ALTER TABLE tasks ADD COLUMN start_time time, ADD COLUMN end_time time;

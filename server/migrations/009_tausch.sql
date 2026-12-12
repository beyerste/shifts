-- Schichttausch: eine Person gibt Einsätze ab (give) und übernimmt optional Einsätze der anderen (take).
-- Bei Annahme entstehen Ausnahmen im Plan mit reason = 'swap'.
CREATE TABLE swap_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id      uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  from_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'withdrawn', 'expired')),
  message      text CHECK (char_length(message) <= 500),
  created_at   timestamptz NOT NULL DEFAULT now(),
  answered_at  timestamptz,
  CHECK (from_user_id <> to_user_id)
);
CREATE INDEX swap_requests_team_idx ON swap_requests (team_id, created_at DESC);
CREATE INDEX swap_requests_to_idx ON swap_requests (to_user_id, status);

CREATE TABLE swap_items (
  swap_request_id uuid NOT NULL REFERENCES swap_requests (id) ON DELETE CASCADE,
  shift_id        uuid NOT NULL REFERENCES shifts (id) ON DELETE CASCADE,
  date            date NOT NULL,
  -- give: Einsatz der anfragenden Person geht an die andere; take: umgekehrt
  direction       text NOT NULL CHECK (direction IN ('give', 'take')),
  PRIMARY KEY (swap_request_id, shift_id, date)
);

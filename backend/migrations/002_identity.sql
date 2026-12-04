-- Better Auth 1.7.29 default PostgreSQL schema with the Anonymous plugin.
CREATE TABLE public."user" (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  "emailVerified" boolean NOT NULL DEFAULT false,
  image text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "isAnonymous" boolean DEFAULT false
);
CREATE TABLE public.session (
  id text PRIMARY KEY,
  token text NOT NULL UNIQUE,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "ipAddress" text,
  "userAgent" text,
  "userId" text NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE
);
CREATE INDEX ON public.session("userId");
CREATE TABLE public.account (
  id text PRIMARY KEY,
  "accountId" text NOT NULL,
  "providerId" text NOT NULL,
  "userId" text NOT NULL REFERENCES public."user"(id) ON DELETE CASCADE,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  scope text,
  password text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("providerId", "accountId")
);
CREATE INDEX ON public.account("userId");
CREATE TABLE public.verification (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON public.verification(identifier);

CREATE TABLE panam.owner_identities (
  auth_user_id text PRIMARY KEY REFERENCES public."user"(id),
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  disabled_at timestamptz
);
CREATE UNIQUE INDEX ON panam.owner_identities(owner_id) WHERE disabled_at IS NULL;
CREATE TABLE panam.guest_recovery (
  owner_id uuid PRIMARY KEY REFERENCES panam.owners(id),
  digest bytea NOT NULL UNIQUE,
  issued_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE panam.identity_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES panam.owners(id),
  event text NOT NULL CHECK (event IN ('guest_recovered', 'google_linked')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE panam.auth_rate_limits (
  key text PRIMARY KEY,
  attempts integer NOT NULL,
  window_end timestamptz NOT NULL
);
CREATE TABLE panam.google_oauth_states (
  digest bytea PRIMARY KEY,
  auth_user_id text NOT NULL REFERENCES public."user"(id),
  session_id text NOT NULL REFERENCES public.session(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('link', 'gmail')),
  verifier text NOT NULL,
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX ON panam.google_oauth_states(expires_at);

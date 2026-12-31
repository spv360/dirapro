This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Accounts, onboarding and dashboard

Professionals can register at `/register`, build a profile through a 9-step guided setup at `/onboarding`, manage it from `/dashboard`, and publish it at `/profile/<username>`. `alex-morgan` remains the built-in demo profile.

The local adapter stores data on disk:

- Data: `<DIRA_DATA_DIR or .data>/platform.json` (users, profiles, sessions).
- Images: `<DIRA_DATA_DIR or .data>/uploads/profiles/<profileId>/`. JPEG/PNG/WebP, 8 MB max, content-type and magic bytes checked.
- Passwords: scrypt with per-user salt. Sessions: random token stored as SHA-256, HttpOnly `dira_session` cookie, TTL `DIRA_SESSION_TTL_SECONDS` (default 7 days).
- Draft profiles and their images are visible only to the owner; published profiles are public.

On Vercel, local filesystem writes are always blocked. With the Supabase backend,
account and Journey writes are allowed on Preview when the public Supabase URL
and anon/publishable key are configured; Production additionally requires
`DIRA_ENABLE_ACCOUNT_WRITES=true`. `DIRA_PUBLISHING_DISABLED=true` disables writes.

Known local-only limitations: JSON file storage is not durable or multi-instance safe, login throttling is in memory, uploaded-but-never-saved images are not garbage collected, and there is no email verification or password reset.

### Supabase password recovery

Add `https://<your-app-domain>/auth/confirm?next=%2Freset-password` to the
Supabase Auth URL Configuration redirect allow list for each production,
preview, or local origin that sends recovery emails. Supabase falls back to the
Site URL if the requested redirect is not allowed. The default
`{{ .ConfirmationURL }}` email template uses PKCE and must be opened in the
browser that requested it. For recovery on a different device, configure the
Supabase **Reset Password** email template to use the one-time token hash:

```html
<a href="{{ .RedirectTo }}&amp;token_hash={{ .TokenHash }}&amp;type=recovery">Reset password</a>
```

The application supplies `/auth/confirm?next=%2Freset-password` as `RedirectTo`.
After verification, the callback redirects to `/reset-password`. Configure the
template for each Supabase project and test delivery, expiration, and a complete
reset in a non-production project. Recovery uses the same Supabase public key,
HttpOnly session cookies and account write controls as sign-in; it does not
require a service-role key.

For Vercel Preview, configure `DIRA_BACKEND=supabase`, a resolvable
`NEXT_PUBLIC_SUPABASE_URL`, and either `NEXT_PUBLIC_SUPABASE_ANON_KEY` or
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for the Preview environment. Check
that the URL and public key belong to the same active Supabase project.
Environment changes require a new deployment. Runtime logs identify recovery
configuration, initialization, Supabase status, and known network error codes
without recording credentials or submitted email addresses.

After a production build, run `node --test tests/auth.recovery.integration.test.ts`
from `apps/web` to exercise recovery and session persistence against a local
Supabase HTTP fixture. This test requires the repository-root dependencies and
Playwright's Chromium browser.

## Supabase profile and Journey content

The Supabase adapter uses the private `dira-media` bucket and the signed-in
user's session for profile, cover, contribution, and portfolio images. The
existing storage policies permit owners to access their own files and allow
anonymous reads only for files referenced by a published profile. JPEG, PNG,
and WebP images are limited to 8 MB and checked for matching file signatures
before attachment. Uploads that are never saved to a profile are not
automatically removed.

Journey owners can create, edit, publish, archive, and delete entries at
`/profile/<username>/share`. Supabase stores entries, media references and
Current Moment references in PostgreSQL and attachments in the same private
bucket. Public reads require both a published profile and a published, public
Journey item. Files are delivered through access-controlled routes with no-store
headers. Supabase objects left behind after replacing or deleting an attachment
are not automatically removed.

The local demo Journey continues to use `DIRA_OWNER_PASSCODE` (8+ characters),
`DIRA_SESSION_SECRET` (16+ characters), and optionally `DIRA_DATA_DIR` for its
filesystem data. Demo Journey editing is disabled when using Supabase or Vercel.

Apply migrations in `supabase/migrations` in timestamp order. When using the
Supabase SQL Editor, apply `20261127100000_complete_profile_sections.sql`
followed by `20261127110000_journey_write_rpc.sql` after the three existing
foundation migrations. Test both migrations, RLS and Storage policies against a
non-production project before applying them to production.

Run `psql -v ON_ERROR_STOP=1 -f ../../supabase/tests/content_media_rls.sql`
from `apps/web` against a **disposable**, migrated local database using an
administrative connection. The test rolls back its fixture data. It exercises
database policies but does not replace testing against a real Supabase project.

For Supabase, the authenticated server issues a single-object signed upload
URL and the browser uploads directly to Storage, avoiding Vercel's request-body
limit. The server verifies the stored size and file signature before attaching
the object. Local development continues to upload through the Next.js route.
Media responses are streamed, including byte-range responses for video.

```bash
npm test                 # unit tests
npm run build && npm run test:integration   # HTTP tests against a production build
```

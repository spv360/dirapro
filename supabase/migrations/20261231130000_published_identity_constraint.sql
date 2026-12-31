-- A published profile needs a non-blank name and headline, whichever path writes it.
-- "Blank" matches JavaScript String.prototype.trim(). The characters are listed
-- explicitly because [[:space:]] varies with the database locale.
-- Drafts are unaffected. Adding the constraint validates existing rows and fails,
-- changing nothing, if any published profile violates it.
alter table public.profiles
  add constraint profiles_published_identity_check
  check (
    status <> 'published'
    or (
      full_name ~ '[^\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]'
      and headline ~ '[^\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]'
    )
  );

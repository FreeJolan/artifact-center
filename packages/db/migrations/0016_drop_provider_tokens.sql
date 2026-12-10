-- Sign-in providers' tokens are no longer stored (they are only needed during the sign-in itself); clear the ones
-- kept by earlier versions.
UPDATE "account" SET "access_token" = NULL, "refresh_token" = NULL, "id_token" = NULL
WHERE "access_token" IS NOT NULL OR "refresh_token" IS NOT NULL OR "id_token" IS NOT NULL;

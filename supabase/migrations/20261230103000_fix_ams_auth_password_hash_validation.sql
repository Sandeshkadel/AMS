-- Fix the production password RPC hash guard.
-- The previous expression over-escaped the '$' separators and rejected valid
-- Node scrypt hashes. Parse and validate the exact six-part serialization.
CREATE OR REPLACE FUNCTION public.ams_auth_update_password(
  p_token text,
  p_new_hash text,
  p_gate_secret text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
DECLARE
  v_user_id bigint;
  v_parts text[];
BEGIN
  IF NOT public.ams_auth_gate_ok(p_gate_secret) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Authentication service unavailable.');
  END IF;

  IF coalesce(length(p_new_hash), 0) > 200 OR coalesce(length(p_new_hash), 0) < 100 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid password hash.');
  END IF;

  v_parts := string_to_array(p_new_hash, '$');
  IF cardinality(v_parts) <> 6
     OR v_parts[1] <> 'scrypt'
     OR v_parts[2] <> '16384'
     OR v_parts[3] <> '8'
     OR v_parts[4] <> '1'
     OR length(v_parts[5]) <> 22
     OR v_parts[5] !~ '^[A-Za-z0-9_-]+$'
     OR length(v_parts[6]) <> 86
     OR v_parts[6] !~ '^[A-Za-z0-9_-]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid password hash.');
  END IF;

  SELECT u.id
    INTO v_user_id
  FROM public.ams_auth_sessions s
  JOIN public.ams_auth_users u ON u.id = s.user_id
  WHERE s.token_hash = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256')
    AND s.expires_at > now()
    AND u.is_active = true
  LIMIT 1
  FOR UPDATE OF u;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Authentication required.');
  END IF;

  UPDATE public.ams_auth_users
  SET password_hash = p_new_hash,
      updated_at = now()
  WHERE id = v_user_id;

  DELETE FROM public.ams_auth_sessions
  WHERE user_id = v_user_id
    AND token_hash <> extensions.digest(convert_to(p_token, 'UTF8'), 'sha256');

  RETURN jsonb_build_object('ok', true, 'message', 'Password updated successfully.');
END;
$function$;

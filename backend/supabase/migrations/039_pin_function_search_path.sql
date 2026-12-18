-- Supabase project ListenAI (qtfoqroezsdznbimeopj): pins search_path on the 41 public functions the security advisor flagged as
-- role-mutable (lint 0011). Already applied on 2026-12-18 with apply_migration (pin_function_search_path_20261218);
-- this file keeps the repo in step with the database.
-- Search path: public, extensions, pg_temp (the schemas the API roles already use, minus "$user"; pg_temp last so a
-- temp table cannot shadow a real one). Each body was checked: every bare name was matched against the catalog and the
-- few hits read by hand; bare names resolve in public, extensions or pg_catalog, other schemas are written out
-- (auth.uid()), and no flagged function is fired by an auth or storage trigger.
-- Skipped, left unpinned: none (the uuid_generate_v4() callers keep working because extensions is on the pinned path).
-- Metadata only, safe to run more than once. Undo: ../rollbacks/039_rollback.sql.

BEGIN;
ALTER FUNCTION public._pgrst_reload() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.can_synthesize(p_user_id uuid, p_characters integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.can_synthesize_v2(p_user_id uuid, p_characters integer, p_estimated_seconds integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.claim_next_music_job() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.claim_next_sound_effect_job() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.claim_next_tts_job() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.cleanup_old_job_texts() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.create_music_api_key(p_user_id uuid, p_key_hash text, p_key_prefix text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.create_music_job(p_user_id uuid, p_prompt text, p_duration_sec integer, p_cache_key text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.create_sound_effect_job(p_user_id uuid, p_prompt text, p_duration_sec integer, p_cache_key text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.create_tts_job(p_user_id uuid, p_voice_id text, p_model_id text, p_speed numeric, p_format audio_format, p_input_text_hash text, p_input_char_count integer, p_cache_key text, p_text text, p_article_id uuid, p_article_title text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.create_tts_job(p_user_id uuid, p_voice_id text, p_model_id text, p_speed numeric, p_format audio_format, p_input_text_hash text, p_input_char_count integer, p_cache_key text, p_text text, p_article_id uuid, p_article_title text, p_cloned_voice_id uuid, p_voice_url text, p_cloning_model cloning_model) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.credit_pending_rewards(p_user_id text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_cached_audio(p_cache_key text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_cached_music(p_cache_key text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_cached_sound_effect(p_cache_key text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_cloned_voice_for_synthesis(p_voice_id uuid, p_user_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_marketplace_voices(p_tags text[], p_search text, p_sort_by text, p_limit integer, p_offset integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_music_job_for_user(p_job_id uuid, p_user_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_pending_rewards(p_user_id text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_sound_effect_job_for_user(p_job_id uuid, p_user_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_tts_job(p_job_id uuid, p_user_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_user_by_device(p_device_id text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_user_cloned_voices(p_user_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.link_device_to_user(p_user_id uuid, p_device_id text, p_platform text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.list_music_api_keys(p_user_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.migrate_device_data_to_user(p_user_id uuid, p_device_id text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.record_cloned_voice_usage(p_voice_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.record_shared_voice_usage(p_shared_voice_id uuid, p_used_by_user_id text, p_characters integer, p_seconds numeric, p_job_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.revoke_music_api_key(p_user_id uuid, p_key_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.revoke_shared_voice(p_shared_voice_id uuid, p_reason text, p_revoked_by text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.set_default_cloned_voice(p_user_id uuid, p_voice_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_device_last_seen() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_job_progress(p_job_id uuid, p_status tts_job_status, p_progress_sec integer, p_chunks_completed integer, p_audio_path text, p_duration_sec integer, p_error_code text, p_error_message text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_music_job_status(p_job_id uuid, p_status music_job_status, p_audio_path text, p_error_code text, p_error_message text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_shared_voice_rating() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_sound_effect_job_status(p_job_id uuid, p_status sound_effect_job_status, p_audio_path text, p_error_code text, p_error_message text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_updated_at_column() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_usage_actual_seconds(p_user_id uuid, p_estimated_seconds integer, p_actual_seconds integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.upsert_cache_entry(p_cache_key text, p_audio_path text, p_format audio_format, p_duration_sec integer, p_file_size_bytes integer, p_voice_id text, p_model_id text, p_speed numeric, p_text_hash text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.validate_music_api_key(p_key_hash text) SET search_path = public, extensions, pg_temp;
COMMIT;

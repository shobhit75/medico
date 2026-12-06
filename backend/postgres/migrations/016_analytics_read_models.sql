-- Aggregate-only read models and a narrow identity resolver for the analytics service.
-- Analytics login receives no direct SELECT on clinical or identity tables.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medicore_analytics_reader') THEN
    EXECUTE 'CREATE ROLE medicore_analytics_reader NOLOGIN';
  END IF;
END
$$;

CREATE OR REPLACE VIEW analytics_operations_summary AS
SELECT
  (SELECT count(*)::int FROM appointments) AS appointments_total,
  (SELECT count(*)::int FROM appointments WHERE status IN ('scheduled','checked_in','in_consultation')) AS appointments_active,
  (SELECT count(*)::int FROM admissions WHERE status='admitted') AS admissions_active,
  (SELECT count(*)::int FROM beds b JOIN wards w ON w.id=b.ward_id
     WHERE b.active=TRUE AND w.active=TRUE) AS beds_total,
  (SELECT count(*)::int FROM admissions a JOIN beds b ON b.id=a.bed_id
     JOIN wards w ON w.id=b.ward_id
     WHERE a.status='admitted' AND b.active=TRUE AND w.active=TRUE) AS beds_occupied,
  (SELECT count(*)::int FROM appointment_waitlist WHERE status IN ('waiting','contacted')) AS waitlist_open,
  (SELECT count(*)::int FROM lab_orders WHERE status IN ('ordered','collected','processing')) AS lab_orders_open,
  (SELECT count(*)::int FROM invoices WHERE status IN ('issued','part_paid')) AS invoices_outstanding;

CREATE OR REPLACE VIEW analytics_appointment_daily AS
SELECT
  (starts_at AT TIME ZONE 'Asia/Kolkata')::date AS service_date,
  count(*)::int AS appointments_total,
  count(*) FILTER (WHERE status='completed')::int AS completed,
  count(*) FILTER (WHERE status='cancelled')::int AS cancelled,
  count(*) FILTER (WHERE status='no_show')::int AS no_show
FROM appointments
GROUP BY (starts_at AT TIME ZONE 'Asia/Kolkata')::date;

CREATE OR REPLACE FUNCTION analytics_lab_turnaround(p_start_date DATE, p_end_date DATE)
RETURNS TABLE(completed_orders INTEGER, median_hours NUMERIC, p90_hours NUMERIC)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT
    count(*)::int,
    round((percentile_cont(0.5) WITHIN GROUP (
      ORDER BY extract(epoch FROM (completed_at-created_at))/3600
    ))::numeric, 2),
    round((percentile_cont(0.9) WITHIN GROUP (
      ORDER BY extract(epoch FROM (completed_at-created_at))/3600
    ))::numeric, 2)
  FROM public.lab_orders
  WHERE status='completed'
    AND completed_at IS NOT NULL
    AND (created_at AT TIME ZONE 'Asia/Kolkata')::date >= p_start_date
    AND (created_at AT TIME ZONE 'Asia/Kolkata')::date <= p_end_date
$function$;

CREATE OR REPLACE VIEW analytics_population_summary AS
SELECT
  CASE
    WHEN date_part('year', age(current_date, date_of_birth)) < 18 THEN 'under_18'
    WHEN date_part('year', age(current_date, date_of_birth)) < 40 THEN '18_39'
    WHEN date_part('year', age(current_date, date_of_birth)) < 65 THEN '40_64'
    ELSE '65_plus'
  END AS age_band,
  sex,
  count(*)::int AS patient_count
FROM patients
GROUP BY age_band, sex
HAVING count(*) >= 5;

CREATE OR REPLACE FUNCTION analytics_resolve_member(p_external_subject VARCHAR)
RETURNS TABLE(user_id TEXT, active BOOLEAN, roles VARCHAR[])
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id::text, u.active,
         COALESCE(array_agg(DISTINCT ur.role_code)
           FILTER (WHERE ur.role_code IS NOT NULL), ARRAY[]::varchar[])
  FROM public.app_users u
  LEFT JOIN public.user_roles ur ON ur.user_id=u.id
  WHERE u.external_subject=p_external_subject
  GROUP BY u.id, u.active
$$;

REVOKE ALL ON FUNCTION analytics_resolve_member(VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION analytics_lab_turnaround(DATE, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics_resolve_member(VARCHAR) TO medicore_analytics_reader;
GRANT SELECT ON analytics_operations_summary, analytics_appointment_daily,
  analytics_population_summary TO medicore_analytics_reader;
GRANT EXECUTE ON FUNCTION analytics_lab_turnaround(DATE, DATE)
  TO medicore_analytics_reader;

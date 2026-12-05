-- MediCore relational assessment schema (PostgreSQL 16+).
-- FastAPI business routes still use MongoDB; this schema is not a runtime cut-over.
CREATE TABLE IF NOT EXISTS app_users (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 external_subject VARCHAR(200) NOT NULL UNIQUE,
 display_name VARCHAR(160) NOT NULL DEFAULT '',
 email VARCHAR(254) NOT NULL DEFAULT '',
 active BOOLEAN NOT NULL DEFAULT TRUE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS roles(code VARCHAR(32) PRIMARY KEY, description VARCHAR(200) NOT NULL);
INSERT INTO roles(code,description) VALUES
 ('admin','Administrator'),('doctor','Treating clinician'),('nurse','Nursing care'),
 ('front_desk','Patient intake and scheduling'),('lab_technician','Lab operations'),
 ('billing_officer','Invoices and payment ledger')
ON CONFLICT(code) DO UPDATE SET description=EXCLUDED.description;
CREATE TABLE IF NOT EXISTS user_roles(
 user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
 role_code VARCHAR(32) NOT NULL REFERENCES roles(code),
 assigned_by UUID REFERENCES app_users(id),
 assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,role_code)
);
CREATE TABLE IF NOT EXISTS departments(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code VARCHAR(32) NOT NULL UNIQUE,
 name VARCHAR(120) NOT NULL UNIQUE, active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS clinicians(
 user_id UUID PRIMARY KEY REFERENCES app_users(id),
 department_id UUID REFERENCES departments(id),
 registration_id VARCHAR(100) UNIQUE,
 active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS patients(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), mrn VARCHAR(40) NOT NULL UNIQUE,
 full_name VARCHAR(160) NOT NULL, date_of_birth DATE NOT NULL,
 sex VARCHAR(16) NOT NULL CHECK(sex IN ('female','male','other','unknown')),
 phone VARCHAR(40) NOT NULL DEFAULT '', email VARCHAR(254) NOT NULL DEFAULT '',
 status VARCHAR(16) NOT NULL DEFAULT 'intake' CHECK(status IN ('intake','active','discharged')),
 assigned_clinician UUID REFERENCES clinicians(user_id),
 created_by UUID REFERENCES app_users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patients_clinician_status_idx ON patients(assigned_clinician,status);
CREATE TABLE IF NOT EXISTS patient_consents(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 purpose VARCHAR(32) NOT NULL CHECK(purpose IN ('treatment','records','interoperability','analytics','notifications')),
 granted BOOLEAN NOT NULL, source VARCHAR(24) NOT NULL CHECK(source IN ('paper','portal','verbal','other')),
 reference_code VARCHAR(100) NOT NULL DEFAULT '', recorded_by UUID REFERENCES app_users(id),
 valid_from TIMESTAMPTZ NOT NULL DEFAULT now(), valid_until TIMESTAMPTZ, revoked_at TIMESTAMPTZ,
 CHECK(valid_until IS NULL OR valid_until>valid_from)
);
CREATE INDEX IF NOT EXISTS patient_consents_lookup_idx ON patient_consents(patient_id,purpose,granted,valid_until);
CREATE TABLE IF NOT EXISTS appointments(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 clinician_id UUID REFERENCES clinicians(user_id),
 starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
 reason VARCHAR(1000) NOT NULL DEFAULT '',
 status VARCHAR(24) NOT NULL DEFAULT 'scheduled'
  CHECK(status IN ('scheduled','checked_in','in_consultation','completed','cancelled','no_show')),
 created_by UUID REFERENCES app_users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(ends_at>starts_at)
);
CREATE INDEX IF NOT EXISTS appointments_patient_start_idx ON appointments(patient_id,starts_at);
CREATE INDEX IF NOT EXISTS appointments_clinician_start_idx ON appointments(clinician_id,starts_at);
CREATE UNIQUE INDEX IF NOT EXISTS appointments_active_slot_uq ON appointments(clinician_id,starts_at)
 WHERE clinician_id IS NOT NULL AND status IN ('scheduled','checked_in','in_consultation');
CREATE TABLE IF NOT EXISTS appointment_status_history(
 id BIGSERIAL PRIMARY KEY, appointment_id UUID NOT NULL REFERENCES appointments(id) ON DELETE RESTRICT,
 from_status VARCHAR(24), to_status VARCHAR(24) NOT NULL,
 changed_by UUID REFERENCES app_users(id), changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(to_status IN ('scheduled','checked_in','in_consultation','completed','cancelled','no_show'))
);
CREATE TABLE IF NOT EXISTS appointment_waitlist(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 clinician_id UUID REFERENCES clinicians(user_id),
 requested_from TIMESTAMPTZ NOT NULL, requested_until TIMESTAMPTZ NOT NULL,
 priority VARCHAR(16) NOT NULL DEFAULT 'routine' CHECK(priority IN ('routine','urgent')),
 status VARCHAR(16) NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','contacted','booked','cancelled')),
 appointment_id UUID REFERENCES appointments(id), notes VARCHAR(1000) NOT NULL DEFAULT '',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(requested_until>=requested_from), CHECK((status='booked')=(appointment_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS waitlist_queue_idx ON appointment_waitlist(priority DESC,created_at)
 WHERE status IN ('waiting','contacted');
CREATE TABLE IF NOT EXISTS lab_orders(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 ordered_by UUID REFERENCES clinicians(user_id), test_code VARCHAR(80) NOT NULL DEFAULT '',
 test_name VARCHAR(160) NOT NULL, specimen VARCHAR(100) NOT NULL DEFAULT '',
 priority VARCHAR(16) NOT NULL DEFAULT 'routine' CHECK(priority IN ('routine','urgent','stat')),
 status VARCHAR(16) NOT NULL DEFAULT 'ordered'
  CHECK(status IN ('ordered','collected','processing','completed','cancelled')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ,
 CHECK(completed_at IS NULL OR completed_at>=created_at)
);
CREATE INDEX IF NOT EXISTS lab_orders_patient_created_idx ON lab_orders(patient_id,created_at);
CREATE TABLE IF NOT EXISTS lab_observations(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 lab_order_id UUID NOT NULL REFERENCES lab_orders(id) ON DELETE RESTRICT,
 code VARCHAR(80) NOT NULL DEFAULT '', display VARCHAR(160) NOT NULL,
 value_numeric NUMERIC(18,6), value_text TEXT, unit_code VARCHAR(32) NOT NULL DEFAULT '',
 reference_low NUMERIC(18,6), reference_high NUMERIC(18,6),
 observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK(value_numeric IS NOT NULL OR value_text IS NOT NULL),
 CHECK(reference_low IS NULL OR reference_high IS NULL OR reference_low<=reference_high)
);
CREATE TABLE IF NOT EXISTS wards(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), department_id UUID REFERENCES departments(id),
 code VARCHAR(32) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS beds(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), ward_id UUID NOT NULL REFERENCES wards(id),
 code VARCHAR(40) NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE, UNIQUE(ward_id,code)
);
CREATE TABLE IF NOT EXISTS admissions(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 bed_id UUID NOT NULL REFERENCES beds(id) ON DELETE RESTRICT,
 diagnosis VARCHAR(500) NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'admitted' CHECK(status IN ('admitted','discharged')),
 admitted_at TIMESTAMPTZ NOT NULL DEFAULT now(), discharged_at TIMESTAMPTZ,
 CHECK(discharged_at IS NULL OR discharged_at>=admitted_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS admissions_one_active_patient_uq ON admissions(patient_id) WHERE status='admitted';
CREATE UNIQUE INDEX IF NOT EXISTS admissions_one_active_bed_uq ON admissions(bed_id) WHERE status='admitted';
CREATE TABLE IF NOT EXISTS prescriptions(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 prescriber_id UUID NOT NULL REFERENCES clinicians(user_id),
 status VARCHAR(16) NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','discontinued')),
 issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS prescription_items(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 prescription_id UUID NOT NULL REFERENCES prescriptions(id) ON DELETE RESTRICT,
 medication_name VARCHAR(120) NOT NULL, dose VARCHAR(80) NOT NULL, route VARCHAR(24) NOT NULL,
 frequency VARCHAR(100) NOT NULL, duration_days INTEGER NOT NULL CHECK(duration_days BETWEEN 1 AND 365),
 quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10000),
 refills INTEGER NOT NULL DEFAULT 0 CHECK(refills BETWEEN 0 AND 12)
);
CREATE TABLE IF NOT EXISTS invoices(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 currency CHAR(3) NOT NULL CHECK(currency IN ('INR','USD','EUR','GBP')),
 total_minor BIGINT NOT NULL CHECK(total_minor>=0),
 paid_minor BIGINT NOT NULL DEFAULT 0 CHECK(paid_minor>=0 AND paid_minor<=total_minor),
 status VARCHAR(16) NOT NULL CHECK(status IN ('draft','issued','part_paid','paid','void')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS invoice_lines(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
 description VARCHAR(200) NOT NULL, quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 10000),
 unit_price_minor BIGINT NOT NULL CHECK(unit_price_minor>=0),
 line_total_minor BIGINT GENERATED ALWAYS AS(quantity::BIGINT*unit_price_minor) STORED
);
CREATE TABLE IF NOT EXISTS payments(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
 amount_minor BIGINT NOT NULL CHECK(amount_minor>0),
 method VARCHAR(24) NOT NULL CHECK(method IN ('cash','card_terminal','upi','bank_transfer','insurance')),
 provider_reference VARCHAR(120) NOT NULL DEFAULT '', received_by UUID REFERENCES app_users(id),
 received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS clinical_documents(
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
 storage_key VARCHAR(500) NOT NULL UNIQUE, media_type VARCHAR(120) NOT NULL,
 byte_size BIGINT NOT NULL CHECK(byte_size BETWEEN 0 AND 52428800),
 uploaded_by UUID REFERENCES app_users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 deleted_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS audit_events(
 id BIGSERIAL PRIMARY KEY, actor_id UUID REFERENCES app_users(id), action VARCHAR(80) NOT NULL,
 entity_type VARCHAR(80) NOT NULL, entity_id VARCHAR(100) NOT NULL,
 details JSONB NOT NULL DEFAULT '{}'::jsonb, occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_entity_time_idx ON audit_events(entity_type,entity_id,occurred_at DESC);

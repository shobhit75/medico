-- Require every active or historical patient-account link to refer to a
-- PostgreSQL account explicitly assigned the Patient role.
ALTER TABLE patient_account_links
    ADD COLUMN IF NOT EXISTS role_code VARCHAR(32) NOT NULL DEFAULT 'patient'
    CHECK (role_code = 'patient');

ALTER TABLE patient_account_links
    ADD CONSTRAINT patient_account_links_patient_role_fk
    FOREIGN KEY (user_id, role_code)
    REFERENCES user_roles(user_id, role_code)
    ON DELETE RESTRICT;

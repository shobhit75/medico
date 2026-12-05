-- Preserve department and ward descriptions and bed classification fields.
ALTER TABLE departments
    ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

ALTER TABLE wards
    ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

ALTER TABLE beds
    ADD COLUMN IF NOT EXISTS category VARCHAR(20) NOT NULL DEFAULT 'general'
    CHECK (category IN ('general','private','icu','isolation','maternity','pediatric','other'));

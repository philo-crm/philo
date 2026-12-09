-- The field a stage asks for on entry — ADR-0024. Deleting the field clears it.
ALTER TABLE `stages` ADD `ask_field_id` integer REFERENCES funnel_fields(id) ON DELETE set null;

-- The reviewer can retitle an item. title_edited_at keeps a later refresh from the source from
-- overwriting it; title_exported_at is when scripts/screen.ts last wrote that title to content/.
ALTER TABLE raw_items ADD COLUMN title_edited_at TEXT;
ALTER TABLE raw_items ADD COLUMN title_exported_at TEXT;

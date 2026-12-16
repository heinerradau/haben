-- Laufende Kosten von Hand (Geschäftsbereiche): Einstellung einer Auswertung, frei änderbar; jede Änderung steht im
-- Änderungsprotokoll, und wie bei jeder protokollierten Tabelle lehnt ein Trigger TRUNCATE ab (wie 0407).
CREATE OR REPLACE TRIGGER business_fixed_items_audit AFTER INSERT OR UPDATE OR DELETE ON business_fixed_items
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_fixed_items_no_truncate BEFORE TRUNCATE ON business_fixed_items
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();

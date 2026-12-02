-- Geschäftsbereiche des Forks: Bereiche, Regeln, Zuordnungen von Hand, Klartext-Namen und Warenbestand sind Einstellungen
-- einer Auswertung und frei änderbar; jede Änderung steht im Änderungsprotokoll. Wie bei jeder protokollierten Tabelle
-- lehnt ein Trigger TRUNCATE ab. Ersetzt die Trigger aus den früheren Fork-Migrationen 0205, 0207 und 0210 (siehe 0406);
-- CREATE OR REPLACE, damit es auf der Testinstanz, wo sie schon bestehen, nicht abbricht.
CREATE OR REPLACE TRIGGER business_areas_audit AFTER INSERT OR UPDATE OR DELETE ON business_areas
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_area_rules_audit AFTER INSERT OR UPDATE OR DELETE ON business_area_rules
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_area_assignments_audit AFTER INSERT OR UPDATE OR DELETE ON business_area_assignments
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_contact_names_audit AFTER INSERT OR UPDATE OR DELETE ON business_contact_names
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_stock_items_audit AFTER INSERT OR UPDATE OR DELETE ON business_stock_items
  FOR EACH ROW EXECUTE FUNCTION haben_audit();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_areas_no_truncate BEFORE TRUNCATE ON business_areas
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_area_rules_no_truncate BEFORE TRUNCATE ON business_area_rules
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_area_assignments_no_truncate BEFORE TRUNCATE ON business_area_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_contact_names_no_truncate BEFORE TRUNCATE ON business_contact_names
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER business_stock_items_no_truncate BEFORE TRUNCATE ON business_stock_items
  FOR EACH STATEMENT EXECUTE FUNCTION haben_reject_truncate();

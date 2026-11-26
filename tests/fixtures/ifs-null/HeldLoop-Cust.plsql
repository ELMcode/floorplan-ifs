layer Cust;
PROCEDURE Check_Guard IS
  amount_ NUMBER := 1;
  present_ BOOLEAN := TRUE;
BEGIN
$IF $$guarded_build $THEN
  WHILE amount_ != (NULL) LOOP EXIT; END LOOP;
$ELSE
  IF amount_ IS NULL THEN NULL; END IF;
$END
  <<scan_rows>>
  LOOP
    CONTINUE scan_rows WHEN amount_ = NULL;
    EXIT scan_rows WHEN NULL <> amount_;
    EXIT scan_rows WHEN amount_ IS NOT NULL;
    EXIT WHEN (amount_ = NULL) OR present_;
    EXIT WHEN (amount_ = NULL) OR present_;
  END LOOP scan_rows;
  CASE
    WHEN (CASE WHEN amount_ > 0 THEN amount_ ELSE 0 END) <> NULL THEN NULL;
    WHEN NVL(amount_, 0) <> 0 THEN amount_ := NULL;
    ELSE NULL; END CASE;
  UPDATE fixture_probe_tab SET amount = NULL WHERE identifier = 7;
  present_ := amount_ IS NULL;
END Check_Guard;

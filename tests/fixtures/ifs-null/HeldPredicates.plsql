layer Core;
PROCEDURE Examine IS
  amount$ NUMBER := 2;
  null#rate NUMBER := 4;
  amount_ NUMBER := 9;
  "NULL" NUMBER := 3;
  txt_ VARCHAR2(200);
  present_ BOOLEAN := TRUE;
BEGIN
  IF amount$ = NULL THEN NULL; END IF;
  IF null#rate = amount$ THEN NULL; END IF;
  IF "NULL" = amount_ THEN NULL; END IF;
  IF "NULL" <> NULL THEN NULL; END IF;
  txt_ := q'{don't parse IF amount$ = NULL THEN}';
  IF txt_ = q'!WHEN NULL != amount_ THEN!' THEN NULL; END IF;
  txt_ := q'<ELSIF amount_ = NULL THEN>'; -- WHILE NULL = amount_ LOOP
  IF NOT (amount_ = ( /* folded */ (NULL) )) THEN NULL; END IF;
  IF (-amount_) = ((NULL)) THEN NULL; END IF;
  IF amount_ = (NULL + amount$) THEN NULL; END IF;
  IF ((NULL) || txt_) = 'Z' THEN NULL; END IF;
  IF (CASE WHEN present_ THEN CASE WHEN amount$ > 0 THEN 2 ELSE 3 END ELSE 0 END) = (NULL) THEN NULL; END IF;
  IF amount_ = (CASE WHEN present_ THEN NULL ELSE amount$ END) THEN NULL; END IF;
  IF present_ THEN
    IF NULL <> amount_ THEN NULL; END IF;
  ELSIF amount$ != NULL THEN NULL;
  END IF;
  IF amount_
     <> /* operator anchor */
     ((NULL)) THEN NULL; END IF;
  IF (
    NULL
  ) != amount_ THEN NULL; END IF;
END Examine;

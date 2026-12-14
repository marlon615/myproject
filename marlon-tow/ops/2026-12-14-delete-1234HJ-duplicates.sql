-- Marlon Tow: remove the 15 duplicate test jobs for plate 1234HJ in the "Test tow" company.
-- Keeps J-00016 (id 2e60befb05004ce8b1d6a4a18ad0c743), which has receipt R-00001.
-- Run ONLY after Marlon says go:
--   npx wrangler d1 execute marlon_tow_db --remote --file ops/2026-12-14-delete-1234HJ-duplicates.sql
-- Each delete is limited to the Test tow company, plate 1234HJ, jobs J-00001 to J-00015,
-- the 15 ids read from the live database on 14 Dec 2026, and jobs with no payment,
-- so J-00016 and every other company stay as they are.

-- Before: expect jobs_1234HJ = 16, to_delete = 15.
SELECT
  (SELECT COUNT(*) FROM jobs WHERE company_id = '5a2i7vryaburbvsx' AND plate = '1234HJ') AS jobs_1234HJ,
  (SELECT COUNT(*) FROM jobs WHERE company_id = '5a2i7vryaburbvsx' AND plate = '1234HJ' AND job_no BETWEEN 1 AND 15
    AND id <> '2e60befb05004ce8b1d6a4a18ad0c743'
    AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.job_id = jobs.id)
    AND id IN (
    '11aeaad7c4284759ae9030035fbdd913',
    '9a2472ecfa4e41cfaf25938ec75a5252',
    'f3d8bb2b42ad456a8363f537620cddd0',
    '5f3ec0d234d44ef28585c8e805c69965',
    'ab1d563681a44ae8a3159f658922c5af',
    '4707582ea19d44da8e8eb0e001e12da7',
    '4b56d43266024c0db3e2811271743d07',
    '8b80fa7e271645e6bcab28b0d4afdfe1',
    '93ede5a85e074d12be487847b9aa333e',
    '8934802efa5d423692321ab0f7474488',
    '934b799df4da4da4acefaeee5c29641b',
    '65cfd654146c40689527150f6b95fe23',
    '824e09ec5cd74827986a1ff7bff4ce49',
    'bcf56b0b80454edabf00751cdc14644e',
    '33fd45a242934930b4da2d0aa415d30d')) AS to_delete;

DELETE FROM photo_data WHERE photo_id IN (SELECT id FROM photos WHERE job_id IN (SELECT id FROM jobs WHERE company_id = '5a2i7vryaburbvsx' AND plate = '1234HJ' AND job_no BETWEEN 1 AND 15
    AND id <> '2e60befb05004ce8b1d6a4a18ad0c743'
    AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.job_id = jobs.id)
    AND id IN (
    '11aeaad7c4284759ae9030035fbdd913',
    '9a2472ecfa4e41cfaf25938ec75a5252',
    'f3d8bb2b42ad456a8363f537620cddd0',
    '5f3ec0d234d44ef28585c8e805c69965',
    'ab1d563681a44ae8a3159f658922c5af',
    '4707582ea19d44da8e8eb0e001e12da7',
    '4b56d43266024c0db3e2811271743d07',
    '8b80fa7e271645e6bcab28b0d4afdfe1',
    '93ede5a85e074d12be487847b9aa333e',
    '8934802efa5d423692321ab0f7474488',
    '934b799df4da4da4acefaeee5c29641b',
    '65cfd654146c40689527150f6b95fe23',
    '824e09ec5cd74827986a1ff7bff4ce49',
    'bcf56b0b80454edabf00751cdc14644e',
    '33fd45a242934930b4da2d0aa415d30d')));
DELETE FROM photos WHERE job_id IN (SELECT id FROM jobs WHERE company_id = '5a2i7vryaburbvsx' AND plate = '1234HJ' AND job_no BETWEEN 1 AND 15
    AND id <> '2e60befb05004ce8b1d6a4a18ad0c743'
    AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.job_id = jobs.id)
    AND id IN (
    '11aeaad7c4284759ae9030035fbdd913',
    '9a2472ecfa4e41cfaf25938ec75a5252',
    'f3d8bb2b42ad456a8363f537620cddd0',
    '5f3ec0d234d44ef28585c8e805c69965',
    'ab1d563681a44ae8a3159f658922c5af',
    '4707582ea19d44da8e8eb0e001e12da7',
    '4b56d43266024c0db3e2811271743d07',
    '8b80fa7e271645e6bcab28b0d4afdfe1',
    '93ede5a85e074d12be487847b9aa333e',
    '8934802efa5d423692321ab0f7474488',
    '934b799df4da4da4acefaeee5c29641b',
    '65cfd654146c40689527150f6b95fe23',
    '824e09ec5cd74827986a1ff7bff4ce49',
    'bcf56b0b80454edabf00751cdc14644e',
    '33fd45a242934930b4da2d0aa415d30d'));
DELETE FROM job_events WHERE job_id IN (SELECT id FROM jobs WHERE company_id = '5a2i7vryaburbvsx' AND plate = '1234HJ' AND job_no BETWEEN 1 AND 15
    AND id <> '2e60befb05004ce8b1d6a4a18ad0c743'
    AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.job_id = jobs.id)
    AND id IN (
    '11aeaad7c4284759ae9030035fbdd913',
    '9a2472ecfa4e41cfaf25938ec75a5252',
    'f3d8bb2b42ad456a8363f537620cddd0',
    '5f3ec0d234d44ef28585c8e805c69965',
    'ab1d563681a44ae8a3159f658922c5af',
    '4707582ea19d44da8e8eb0e001e12da7',
    '4b56d43266024c0db3e2811271743d07',
    '8b80fa7e271645e6bcab28b0d4afdfe1',
    '93ede5a85e074d12be487847b9aa333e',
    '8934802efa5d423692321ab0f7474488',
    '934b799df4da4da4acefaeee5c29641b',
    '65cfd654146c40689527150f6b95fe23',
    '824e09ec5cd74827986a1ff7bff4ce49',
    'bcf56b0b80454edabf00751cdc14644e',
    '33fd45a242934930b4da2d0aa415d30d'));
DELETE FROM jobs WHERE company_id = '5a2i7vryaburbvsx' AND plate = '1234HJ' AND job_no BETWEEN 1 AND 15
    AND id <> '2e60befb05004ce8b1d6a4a18ad0c743'
    AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.job_id = jobs.id)
    AND id IN (
    '11aeaad7c4284759ae9030035fbdd913',
    '9a2472ecfa4e41cfaf25938ec75a5252',
    'f3d8bb2b42ad456a8363f537620cddd0',
    '5f3ec0d234d44ef28585c8e805c69965',
    'ab1d563681a44ae8a3159f658922c5af',
    '4707582ea19d44da8e8eb0e001e12da7',
    '4b56d43266024c0db3e2811271743d07',
    '8b80fa7e271645e6bcab28b0d4afdfe1',
    '93ede5a85e074d12be487847b9aa333e',
    '8934802efa5d423692321ab0f7474488',
    '934b799df4da4da4acefaeee5c29641b',
    '65cfd654146c40689527150f6b95fe23',
    '824e09ec5cd74827986a1ff7bff4ce49',
    'bcf56b0b80454edabf00751cdc14644e',
    '33fd45a242934930b4da2d0aa415d30d');

-- After: expect jobs_1234HJ = 1, kept = 'J-00016 R-00001'.
SELECT
  (SELECT COUNT(*) FROM jobs WHERE company_id = '5a2i7vryaburbvsx' AND plate = '1234HJ') AS jobs_1234HJ,
  (SELECT 'J-' || printf('%05d', j.job_no) || ' R-' || printf('%05d', p.receipt_no)
     FROM jobs j JOIN payments p ON p.job_id = j.id
    WHERE j.id = '2e60befb05004ce8b1d6a4a18ad0c743') AS kept;

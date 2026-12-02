import unittest
from datetime import date
from unittest.mock import patch
from services import bot_management as b
class BotTests(unittest.TestCase):
 def test_date_labels(self):
  self.assertEqual(b.report_date('Nov 6, 2026, 12:07 PM – 6:07 PM IST'), date(2026,11,6))
  self.assertEqual(b.report_date('2026-11-06T12:00:00Z'), date(2026,11,6))
  self.assertIsNone(b.report_date('not reported'))
 def test_inclusive_windows(self):
  self.assertEqual(b.date_window('7d',date(2026,11,16)),(date(2026,11,10),date(2026,11,16)))
  self.assertEqual(b.date_window('30d',date(2026,11,16)),(date(2026,10,18),date(2026,11,16)))
  self.assertEqual(b.date_window('12m',date(2024,2,29)),(date(2023,3,1),date(2024,2,29)))
 def test_filter_before_paging_keeps_source_row_numbers(self):
  tab={'sheetId':0,'title':'Report','merges':[]}
  rows=[['Period'],['2025-01-01'],['2026-11-01'],['2026-11-02'],['Not reported'],['2026-12-01']]
  with patch.object(b,'authorized_report',return_value=[tab]), patch.object(b,'read_sheet_cached',return_value=rows), patch.object(b,'date_window',return_value=(date(2026,10,18),date(2026,11,16))):
   data=b.report_rows('allowed',0,1,1,period='30d')
   self.assertEqual(data['rows'],[['2026-11-02']])
   self.assertEqual(data['row_numbers'],[4])
   self.assertTrue(data['has_more'])
   self.assertEqual(data['undated_count'],1)
 def test_custom_range_is_inclusive_and_filters_before_paging(self):
  tab = {'sheetId': 0, 'title': 'Report', 'merges': []}
  rows = [['Date'], ['2026-11-09'], ['2026-11-10'], ['2026-11-12'], ['2026-11-13'], ['Not reported']]
  start, end = date(2026, 11, 10), date(2026, 11, 12)
  with patch.object(b, 'authorized_report', return_value=[tab]), patch.object(b, 'read_sheet_cached', return_value=rows):
   first = b.report_rows('allowed', 0, 0, 1, start_date=start, end_date=end)
   second = b.report_rows('allowed', 0, 1, 2, start_date=start, end_date=end)
  self.assertEqual(first['rows'], [['2026-11-10']])
  self.assertTrue(first['has_more'])
  self.assertEqual(second['rows'], [['2026-11-12'], ['Not reported']])
  self.assertEqual(second['row_numbers'], [4, 6])
  self.assertEqual((second['date_from'], second['date_to']), ('2026-11-10', '2026-11-12'))
  self.assertFalse(second['has_more'])
 def test_undated_sheet_keeps_records(self):
  with patch.object(b,'authorized_report',return_value=[{'sheetId':0,'title':'Report','merges':[]}]), patch.object(b,'read_sheet_cached',return_value=[['SKU'],['A'],['B']]):
   data=b.report_rows('allowed',0,0,1,period='30d')
   self.assertIsNone(data['date_column'])
   self.assertEqual(data['rows'],[['A']])
   self.assertEqual(data['row_numbers'],[2])
 def test_headers_and_safe_links(self):
  rows=[['bot name','skill name','what it did','how many it did','full report sheet link','last ran','last updated'],['A','Skill','Checked','0','javascript:alert(1)','today','today'],['B','Other','Done','3','https://docs.google.com/spreadsheets/d/abc-123/edit']]
  data=b.activity_from_rows(rows)
  self.assertEqual(len(data),2)
  self.assertEqual(data[0]['quantity'],'0')
  self.assertEqual(data[0]['report_url'],'')
  self.assertEqual(data[1]['report_id'],'abc-123')
 def test_unlinked_denied(self):
  with patch.object(b,'activity',return_value={'activities':[{'report_id':'allowed'}]}):
   with self.assertRaises(PermissionError): b.authorized_report('other')
 def test_grouped_headers_and_paging(self):
  tab={'sheetId':0,'title':"O'OS",'merges':[{'startRowIndex':0,'endRowIndex':2,'startColumnIndex':0,'endColumnIndex':1},{'startRowIndex':0,'endRowIndex':1,'startColumnIndex':1,'endColumnIndex':3}]}
  with patch.object(b,'authorized_report',return_value=[tab]), patch.object(b,'read_sheet_cached',side_effect=[[['Date','OOS'],['','SKU','Qty']],[['today','x','2'],['tomorrow','y','3']]]) as read:
   data=b.report_rows('allowed',0,100,1)
   self.assertEqual(data['headers'],['Date','OOS / SKU','OOS / Qty'])
   self.assertTrue(data['has_more'])
   self.assertEqual(data['first_row'],103)
   self.assertEqual(read.call_args.args[1],"'O''OS'!A103:BZ104")
 def test_first_page_uses_one_cached_read(self):
  tab={'sheetId':0,'title':'OOS','merges':[]}
  with patch.object(b,'authorized_report',return_value=[tab]), patch.object(b,'read_sheet_cached',return_value=[['SKU'],['A'],['B']]) as read:
   data=b.report_rows('allowed',0,0,1)
   self.assertEqual(data['rows'],[['A']])
   self.assertTrue(data['has_more'])
   read.assert_called_once_with('allowed',"'OOS'!A1:BZ3",ttl=60,force_refresh=False)
 def test_activity_refresh_is_explicit(self):
  with patch.object(b,'worksheets',return_value=[{'sheetId':b.SOURCE_GID,'title':'Staff report'}]), patch.object(b,'read_sheet_cached',return_value=[['bot name'],['Bot']]) as read:
   b.activity(force_refresh=True)
   self.assertTrue(read.call_args.kwargs['force_refresh'])
if __name__ == "__main__": unittest.main()

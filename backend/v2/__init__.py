"""Backend for the rebuilt dashboard (see docs/rebuild/PLAN.md).

Every v2 page reads its rows from a *source* (one module per page in
``v2/sources``) through the shared ``/api/v2`` router. Sources only turn
existing tables or services into the common row shape; the frontend
templates decide how the rows look.
"""

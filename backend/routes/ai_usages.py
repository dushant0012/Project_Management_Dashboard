"""AI usage reports share the existing workspace admin authentication."""
from fastapi import APIRouter
from ai_usage.main import create_app

usage_app = create_app()
router = APIRouter(prefix="/api/ai-usages", tags=["AI Usages"])
router.include_router(usage_app.router)

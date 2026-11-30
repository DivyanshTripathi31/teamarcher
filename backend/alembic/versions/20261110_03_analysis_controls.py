"""Add shared analyzer rate-limit counters.

Revision ID: 20261110_03
Revises: 20261109_02
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "20261110_03"
down_revision: Union[str, Sequence[str], None] = "20261109_02"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "analysis_rate_limits",
        sa.Column("key", sa.String(length=160), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("key"),
    )
    op.create_index("ix_analysis_rate_limits_expires_at", "analysis_rate_limits", ["expires_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_analysis_rate_limits_expires_at", table_name="analysis_rate_limits")
    op.drop_table("analysis_rate_limits")

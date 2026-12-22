import re
from typing import Literal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, model_validator

Action = Literal[
    "create_class", "rename_class", "delete_class", "add_attribute",
    "add_method", "create_relation", "change_relation_type", "delete_relation",
    "update_attribute", "update_method", "update_relation",
]

_MULTIPLICITY = re.compile(r"^(\d+|\*)(\.\.(\d+|\*))?$")
_MULTIPLICITY_WORDS = {"n": "*", "m": "*", "many": "*", "muchos": "*", "varios": "*", "muchas": "*", "varias": "*", "una": "1", "0..n": "0..*", "1..n": "1..*", "0..m": "0..*", "1..m": "1..*", "uno": "1"}


def normalize_multiplicity(value):
    """UML multiplicity as the editor stores it ("1", "0..1", "*", "1..*", "0..*", "2..5"), None when absent.
    Common model spellings are fixed ("N", "1..n", "muchos"); anything else, or a range whose lower bound exceeds the upper, is invalid."""
    if value is None or not str(value).strip(): return None
    text = re.sub(r"\s+", "", str(value)).lower().replace("…", "..").replace(".:", "..")
    text = _MULTIPLICITY_WORDS.get(text, text)
    match = _MULTIPLICITY.fullmatch(text)
    if not match: raise ValueError(f"Multiplicidad inválida: {value}")
    low, high = match.group(1), match.group(3)
    if low == "*" and high is not None: raise ValueError(f"Multiplicidad inválida: {value}")
    if high is not None and high != "*" and int(low) > int(high): raise ValueError(f"Multiplicidad inválida: {value}")
    return text

def default_multiplicities(relation_type, source, target):
    """Every association, aggregation and composition carries both multiplicities (source end, target end); inheritance and dependency have none in UML.
    What is missing gets the usual value: a part belongs to one whole, and an association is one-to-many from source to target."""
    kind = str(relation_type or "").lower()
    if kind not in ("association", "aggregation", "composition"): return None, None
    usual = {"association": ("1", "0..*"), "aggregation": ("0..*", "1"), "composition": ("1..*", "1")}[kind]
    if kind == "association" and source and source.endswith("*") and not target: return source, "1"
    return source or usual[0], target or usual[1]


class AssistantCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Action
    class_id: UUID | None = None
    class_name: str | None = None
    new_name: str | None = None
    attribute_name: str | None = None
    attribute_type: str | None = None
    method_name: str | None = None
    return_type: str | None = None
    new_type: str | None = None
    source_class_id: UUID | None = None
    target_class_id: UUID | None = None
    relation_id: UUID | None = None
    relation_type: str | None = None
    source_multiplicity: str | None = None
    target_multiplicity: str | None = None
    requires_confirmation: bool = False

    @model_validator(mode="after")
    def validate_payload(self):
        required = {
            "create_class": ("class_name",),
            "rename_class": ("class_id", "new_name"),
            "delete_class": ("class_id",),
            "add_attribute": ("class_id", "attribute_name", "attribute_type"),
            "add_method": ("class_id", "method_name", "return_type"),
            "create_relation": ("source_class_id", "target_class_id", "relation_type"),
            "change_relation_type": ("relation_id", "relation_type"),
            "delete_relation": ("relation_id",),
            "update_attribute": ("class_id", "attribute_name"),
            "update_method": ("class_id", "method_name"),
            "update_relation": ("relation_id",),
        }[self.action]
        if any(getattr(self, field) in (None, "") for field in required):
            raise ValueError(f"Faltan datos para la acción {self.action}.")
        if self.action in ("update_attribute", "update_method") and not (self.new_name or self.new_type):
            raise ValueError(f"La acción {self.action} necesita un nombre o un tipo nuevo.")
        if self.action == "update_relation" and not (self.relation_type or self.source_multiplicity or self.target_multiplicity):
            raise ValueError("La acción update_relation necesita un tipo o una multiplicidad nueva.")
        for field in ("source_multiplicity", "target_multiplicity"):
            setattr(self, field, normalize_multiplicity(getattr(self, field)))
        if self.action == "create_relation":
            self.source_multiplicity, self.target_multiplicity = default_multiplicities(self.relation_type, self.source_multiplicity, self.target_multiplicity)
        return self

class ParseRequest(BaseModel):
    diagram_id: UUID
    transcript: str = Field(min_length=1, max_length=500)

class ExecuteRequest(BaseModel):
    diagram_id: UUID
    command: AssistantCommand
    confirmed: bool = False
